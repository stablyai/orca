import { createStoredPreference } from '../../../storage/create-stored-preference'

// Per device: one phone can fold every command group while another shows each step.
const NATIVE_CHAT_COLLAPSE_COMMANDS_KEY = 'orca:nativeChatCollapseCommands'

/** Whether chat starts with each group of commands and steps collapsed. Off until the user turns it on. */
export const { useValue: useNativeChatCollapseCommands, setValue: setNativeChatCollapseCommands } =
  createStoredPreference<boolean>({
    key: NATIVE_CHAT_COLLAPSE_COMMANDS_KEY,
    initial: false,
    decode: (raw) => raw === 'true',
    encode: String,
    saveFailedMessage: 'Collapse commands setting could not be saved'
  })
