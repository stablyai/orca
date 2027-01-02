import { randomUUID } from 'node:crypto'
import type {
  TerminalPaneRevealOptions,
  TerminalPaneRevealReply,
  TerminalRevealTarget
} from '#shared/workspace-layout/terminal-surfaces/terminal-pane-reveal'
import { requestRendererReply } from './renderer-reply-request'
import type { RendererRelayWindow, RendererReplySource } from './renderer-reply-source'

const TERMINAL_PANE_REVEAL_TIMEOUT_MS = 10_000
// Keep the renderer's own wait under main's timeout so missing panes answer false cleanly.
const DEFAULT_RENDERER_REVEAL_BUDGET_MS = 8_000
const RENDERER_REVEAL_REPLY_MARGIN_MS = 250

/** Shows a pane or workspace in the window, raising it for a named pane only; false when it did not appear. */
export async function revealTerminalPaneInWindow(
  mainWindow: RendererRelayWindow,
  target: TerminalRevealTarget,
  replySource: RendererReplySource,
  raiseWindow: () => void,
  options?: TerminalPaneRevealOptions
): Promise<boolean> {
  if (options?.signal?.aborted) {
    return false
  }
  const requestTimeoutMs =
    options?.timeoutMs !== undefined
      ? Math.min(TERMINAL_PANE_REVEAL_TIMEOUT_MS, options.timeoutMs)
      : TERMINAL_PANE_REVEAL_TIMEOUT_MS
  if (requestTimeoutMs <= 0) {
    return false
  }
  const rendererBudgetMs =
    options?.timeoutMs !== undefined
      ? Math.min(
          DEFAULT_RENDERER_REVEAL_BUDGET_MS,
          Math.max(
            1,
            requestTimeoutMs -
              Math.min(RENDERER_REVEAL_REPLY_MARGIN_MS, Math.floor(requestTimeoutMs / 4))
          )
        )
      : DEFAULT_RENDERER_REVEAL_BUDGET_MS
  const requestId = randomUUID()
  const cancelInRenderer = (): void => {
    if (mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) {
      return
    }
    try {
      mainWindow.webContents.send('ui:revealTerminalPane', { requestId, cancel: true })
    } catch {
      // Renderer already gone.
    }
  }
  let reply: TerminalPaneRevealReply
  try {
    reply = await requestRendererReply<TerminalPaneRevealReply>(mainWindow, {
      requestId,
      requestChannel: 'ui:revealTerminalPane',
      replyChannel: 'ui:terminalPaneRevealReply',
      replySource,
      payload: { ...target, deadlineAtMs: Date.now() + rendererBudgetMs },
      timeoutMs: requestTimeoutMs,
      timeoutError: 'terminal_reveal_timeout',
      signal: options?.signal,
      abortError: 'terminal_reveal_cancelled'
    })
  } catch (error) {
    if (options?.signal?.aborted) {
      cancelInRenderer()
      return false
    }
    if (error instanceof Error && error.message === 'terminal_reveal_timeout') {
      cancelInRenderer()
    }
    throw error
  }
  if (options?.signal?.aborted) {
    cancelInRenderer()
    return false
  }
  const revealed = reply.revealed === true
  if (revealed && target.tabId) {
    raiseWindow()
  }
  return revealed
}
