import type {
  TerminalPaneRevealReply,
  TerminalRevealTarget
} from '#shared/workspace-layout/terminal-surfaces/terminal-pane-reveal'
import { requestRendererReply } from './renderer-reply-request'
import type { RendererRelayWindow, RendererReplySource } from './renderer-reply-source'

const TERMINAL_PANE_REVEAL_TIMEOUT_MS = 10_000

/** Shows a pane or workspace in the window, raising it for a named pane only; false when it did not appear. */
export async function revealTerminalPaneInWindow(
  mainWindow: RendererRelayWindow,
  target: TerminalRevealTarget,
  replySource: RendererReplySource,
  raiseWindow: () => void,
  options?: { signal?: AbortSignal }
): Promise<boolean> {
  if (options?.signal?.aborted) {
    return false
  }
  const reply = await requestRendererReply<TerminalPaneRevealReply>(mainWindow, {
    requestChannel: 'ui:revealTerminalPane',
    replyChannel: 'ui:terminalPaneRevealReply',
    replySource,
    payload: target,
    timeoutMs: TERMINAL_PANE_REVEAL_TIMEOUT_MS,
    timeoutError: 'terminal_reveal_timeout'
  })
  if (options?.signal?.aborted) {
    return false
  }
  const revealed = reply.revealed === true
  if (revealed && target.tabId) {
    raiseWindow()
  }
  return revealed
}
