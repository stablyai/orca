import { createStoredPreference } from '../../../storage/create-stored-preference'

export const { useValue: useShowNativeChatContextLeft, setValue: setShowNativeChatContextLeft } =
  createStoredPreference<boolean>({
    key: 'orca:showNativeChatContextLeft',
    initial: true,
    decode: (raw) => raw !== 'false',
    encode: String,
    saveFailedMessage: 'Chat context display preference could not be saved'
  })
