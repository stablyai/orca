import { claudeFocusedPlugin, ClaudePluginInputError } from '../../sdk-transport/claude-plugin-ui'
import type { ClaudeModPaneHub } from '../../mod-panes/claude-mod-pane-hub'
import type {
  ClaudeAcquisitionAttempt,
  ClaudeAcquireCallbacks,
  ClaudeSession,
  ClaudeSessionExit
} from '../claude-structured-session-state'

export function claudePluginUiRecovery(
  {
    attempt,
    callbacks,
    sessionId,
    sessions
  }: {
    attempt: ClaudeAcquisitionAttempt
    callbacks: ClaudeAcquireCallbacks
    sessionId: string
    sessions: ReadonlyMap<string, ClaudeSession>
  },
  current: () => ClaudeSession | null,
  modPanes?: Pick<ClaudeModPaneHub, 'observe'>
): (message: Record<string, unknown>) => boolean {
  const endTurn = (plugin: string): void => {
    callbacks.deliver(attempt, sessionId, () => {
      const session = current()
      if (
        session &&
        sessions.get(sessionId) === session &&
        (session.translator?.turnCycle.openedInLiveProviderCycle === true ||
          session.dispatchWaiters.some((waiter) => waiter.clientMessageId !== null))
      ) {
        // A plugin-held tool may never acknowledge interrupt; the exit owner closes the child.
        callbacks.handleExit(sessionId, attempt, new ClaudePluginInputError(plugin))
      }
    })
  }
  return (message) => {
    const plugin = claudeFocusedPlugin(message)
    // Orca's panel draws the panes of a chat attached as a surface, a pane that asks for the
    // keyboard included, so the turn goes on; if that attach then fails, the turn ends after all.
    const unhandledFocus = plugin === null ? undefined : () => endTurn(plugin)
    if (modPanes?.observe(sessionId, attempt.connection, message, unhandledFocus)) {
      return true
    }
    if (plugin === null) {
      return false
    }
    endTurn(plugin)
    return true
  }
}

export function ignoresClaudeRetiredConnection(
  liveSession: ClaudeSession | null,
  current: ClaudeSession | undefined,
  exit: ClaudeSessionExit | undefined
): boolean {
  return Boolean(
    liveSession &&
    current !== liveSession &&
    (exit?.session !== liveSession || exit?.error instanceof ClaudePluginInputError)
  )
}
