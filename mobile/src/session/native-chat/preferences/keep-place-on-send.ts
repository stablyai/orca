import { createStoredPreference } from '../../../storage/create-stored-preference'

export const { useValue: useKeepPlaceOnSend, setValue: setKeepPlaceOnSend } =
  createStoredPreference<boolean>({
    key: 'orca:keepPlaceOnSend',
    initial: false,
    decode: (raw) => raw === 'true',
    encode: String,
    saveFailedMessage: 'Chat scroll preference could not be saved'
  })
