import { createContext, useContext } from 'react'
import type { AgentSessionModStatusLine } from '../../../../../shared/agent-session/mod-panes/agent-session-mod-panes'
import type { ModSiteStore } from './mod-site-store'
import type { NativeChatModPanes } from './use-native-chat-mod-panes'

/** What mods draw at the chat's own sites. Apart from the panes, and the same object for a chat's
 *  life, so a pane's redraw never renders the transcript's rows. */
export const NativeChatModSitesContext = createContext<ModSiteStore | null>(null)

const NO_STATUS: readonly AgentSessionModStatusLine[] = []
export const NativeChatModStatusContext =
  createContext<readonly AgentSessionModStatusLine[]>(NO_STATUS)

/** The chat screen's mod panes, for the header's panel toggle; null on a screen without them. */
export const NativeChatModPanesContext = createContext<NativeChatModPanes | null>(null)

export function useNativeChatModPanesContext(): NativeChatModPanes | null {
  return useContext(NativeChatModPanesContext)
}
