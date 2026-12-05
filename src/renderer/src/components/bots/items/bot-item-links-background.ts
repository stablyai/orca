import { createContext, useContext, useMemo } from 'react'
import type { NativeChatFileLinkContext } from '../../native-chat/links/actions/native-chat-file-link-context'

/** True where the item floats over the app (the Activity popover): its web links open their Orca browser
 *  tab in the background, so the workspace and focus stay put and the floating item stays open. */
export const BotItemLinksInBackgroundContext = createContext(false)

/** The item's link context, marked to open web links in the background where the item floats. */
export function useBotItemLinkContext(
  base: NativeChatFileLinkContext | null
): NativeChatFileLinkContext | null {
  const inBackground = useContext(BotItemLinksInBackgroundContext)
  return useMemo(
    () => (base && inBackground ? { ...base, openWebLinksInBackground: true } : base),
    [base, inBackground]
  )
}
