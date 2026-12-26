import { createStoredPreference } from '../../storage/create-stored-preference'

// Per device, like desktop's setting: one phone can fold package chains while another shows every level.
export const FILE_EXPLORER_COMPACT_FOLDERS_KEY = 'orca:fileExplorerCompactFolders'

/** Whether this phone shows single-child folder chains as one row. Off until the user turns it on. */
export const { useValue: useFileExplorerCompactFolders, setValue: setFileExplorerCompactFolders } =
  createStoredPreference<boolean>({
    key: FILE_EXPLORER_COMPACT_FOLDERS_KEY,
    initial: false,
    decode: (raw) => raw === 'true',
    encode: String,
    saveFailedMessage: 'Compact folders could not be saved'
  })
