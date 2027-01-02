import type { DictationConfigChange, MobileSpeechSetup } from '../dictation/mobile-dictation-setup'

/** What the screen shows while a change is on its way; the host's reply then replaces it. */
export function withDictationChange(
  setup: MobileSpeechSetup,
  change: DictationConfigChange
): MobileSpeechSetup {
  const { enabled, dictationMode, dictationHoldToRecord, dictationLanguage, removeFillerWords } =
    change
  const { deepgramSmartFormat: smartFormat, deepgramProfanityFilter: profanityFilter } = change
  return {
    ...setup,
    ...(enabled === undefined ? {} : { enabled }),
    ...(dictationMode === undefined ? {} : { dictationMode }),
    ...(dictationHoldToRecord === undefined || setup.dictationHoldToRecord === undefined
      ? {}
      : { dictationHoldToRecord }),
    ...(dictationLanguage === undefined ? {} : { dictationLanguage }),
    ...(removeFillerWords === undefined ? {} : { removeFillerWords }),
    ...(setup.deepgram
      ? {
          deepgram: {
            smartFormat: smartFormat ?? setup.deepgram.smartFormat,
            profanityFilter: profanityFilter ?? setup.deepgram.profanityFilter
          }
        }
      : {})
  }
}
