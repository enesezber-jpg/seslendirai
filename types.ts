
export enum VoiceName {
  Kore = 'Kore',
  Puck = 'Puck',
  Charon = 'Charon',
  Fenrir = 'Fenrir',
  Zephyr = 'Zephyr'
}

export interface VoiceOption {
  id: VoiceName;
  name: string;
  description: string;
  gender: 'Male' | 'Female';
}

export const VOICES: VoiceOption[] = [
  { id: VoiceName.Kore, name: 'Kore', description: 'Dengeli ve profesyonel', gender: 'Female' },
  { id: VoiceName.Puck, name: 'Puck', description: 'Genç ve enerjik', gender: 'Male' },
  { id: VoiceName.Charon, name: 'Charon', description: 'Derin ve otoriter', gender: 'Male' },
  { id: VoiceName.Fenrir, name: 'Fenrir', description: 'Sakin ve anlatı odaklı', gender: 'Male' },
  { id: VoiceName.Zephyr, name: 'Zephyr', description: 'Yumuşak ve cana yakın', gender: 'Female' },
];

export interface APIKeyStatus {
  key: string;
  pool: 'user' | 'system';
  status: 'pending' | 'success' | 'error' | 'idle';
  lastError?: string;
  id: string;
}

