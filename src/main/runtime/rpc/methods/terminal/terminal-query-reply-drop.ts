import type { TerminalViewsPart } from '../../../terminal/view/terminal-views-part'
import type { TerminalViewportClient } from './terminal-stream-types'

/** A reply the PTY must not get: one the agent's reply policy suppresses, a phone's without reply authority, or a desktop view's while the host pane or a phone answers (#9156). */
export function isDroppedTerminalQueryReply(
  views: Pick<
    TerminalViewsPart,
    | 'getDriver'
    | 'isHostPaneTerminalQueryOwner'
    | 'isMobileTerminalQueryReplyAuthority'
    | 'shouldForwardTerminalQueryReply'
  >,
  ptyId: string,
  client: TerminalViewportClient | undefined,
  clientId: string,
  text: string
): boolean {
  const lacksAuthority =
    client?.type === 'mobile'
      ? !views.isMobileTerminalQueryReplyAuthority(ptyId, clientId)
      : views.isHostPaneTerminalQueryOwner(ptyId) || views.getDriver(ptyId).kind === 'mobile'
  // Every remote reply obeys the per-agent policy the host's own panes apply.
  return lacksAuthority || !views.shouldForwardTerminalQueryReply(ptyId, text)
}
