export const PHONE_SPEECH_STATUSES = ['ready', 'needs-download', 'unsupported', 'checking'] as const

/** Whether this phone can transcribe the user's language itself. */
export type PhoneSpeechStatus = (typeof PHONE_SPEECH_STATUSES)[number]

/** `downloaded` is 0..1 while a download of this language is running on the phone, else null. */
export type PhoneSpeechReading = { status: PhoneSpeechStatus; downloaded: number | null }
