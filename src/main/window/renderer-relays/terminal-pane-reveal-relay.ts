import type {
  TerminalPaneRevealReply,
  TerminalPaneRevealTarget
} from '../../../shared/workspace-layout/terminal-surfaces/terminal-pane-reveal'
import { requestRendererReply } from './renderer-reply-request'
import type { RendererRelayWindow, RendererReplySource } from './renderer-reply-source'

const TERMINAL_PANE_REVEAL_TIMEOUT_MS = 10_000

/** Shows a pane in the window, then raises the window; resolves false when the pane did not appear. */
export async function revealTerminalPaneInWindow(
  mainWindow: RendererRelayWindow,
  target: TerminalPaneRevealTarget,
  replySource: RendererReplySource,
  raiseWindow: () => void
): Promise<boolean> {
  const reply = await requestRendererReply<TerminalPaneRevealReply>(mainWindow, {
    requestChannel: 'ui:revealTerminalPane',
    replyChannel: 'ui:terminalPaneRevealReply',
    replySource,
    payload: target,
    timeoutMs: TERMINAL_PANE_REVEAL_TIMEOUT_MS,
    timeoutError: 'terminal_reveal_timeout'
  })
  const revealed = reply.revealed === true
  if (revealed) {
    raiseWindow()
  }
  return revealed
}
