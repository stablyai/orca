import { createStoredPreference } from '../storage/create-stored-preference'

export const COMPOSER_LONG_PRESS_DICTATION_KEY = 'orca:composerLongPressDictation'

/** Whether long-pressing the empty message box on this phone starts dictation. Off until the user turns it on. */
export const { useValue: useComposerLongPressDictation, setValue: setComposerLongPressDictation } =
  createStoredPreference<boolean>({
    key: COMPOSER_LONG_PRESS_DICTATION_KEY,
    initial: false,
    decode: (raw) => raw === 'true',
    encode: String,
    saveFailedMessage: 'Long-press dictation could not be saved'
  })
