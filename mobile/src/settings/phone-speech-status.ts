export const PHONE_SPEECH_STATUSES = ['ready', 'needs-download', 'unsupported', 'checking'] as const

/** Whether this phone can transcribe the user's language itself. */
export type PhoneSpeechStatus = (typeof PHONE_SPEECH_STATUSES)[number]
