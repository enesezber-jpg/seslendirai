#!/bin/bash

# Renk tanımlamaları
GREEN='\033[0;32m'
BLUE='\033[0;34m'
NC='\033[0m'

echo -e "${BLUE}1/3 - Proje derleniyor...${NC}"
npm run build

if [ $? -eq 0 ]; then
    echo -e "${GREEN}Derleme başarılı.${NC}"
    
    echo -e "${BLUE}2/3 - Dosyalar sunucuya aktarılıyor...${NC}"
    # Not: ~/.ssh/config dosyanızdaki 'myserver' tanımını kullanır
    scp -r dist/* myserver:/var/www/seslendirai/
    
    if [ $? -eq 0 ]; then
        echo -e "${GREEN}Aktarım başarılı.${NC}"
        
        echo -e "${BLUE}3/3 - Nginx yenileniyor...${NC}"
        ssh myserver "sudo systemctl reload nginx"
        
        echo -e "${GREEN}Uygulama başarıyla güncellendi!${NC}"
        echo -e "${BLUE}URL: https://enesezber.online/seslendirai/${NC}"
    else
        echo "Hata: Dosya aktarımı başarısız oldu."
        exit 1
    fi
else
    echo "Hata: Derleme işlemi başarısız oldu."
    exit 1
fi
