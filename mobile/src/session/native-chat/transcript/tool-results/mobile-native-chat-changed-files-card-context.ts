import { createContext } from 'react'

/** Whether this chat draws the changed-files card. Off outside the chat view, which has no card. */
export const MobileNativeChatChangedFilesCardContext = createContext(false)
