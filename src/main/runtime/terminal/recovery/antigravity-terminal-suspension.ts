import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { observeAntigravitySuspendedFailure } from '../../../acp/acp-dialects/antigravity-suspension-telemetry'
import type { AutomaticSwitchAdapter } from '../../../providers/accounts/automatic-switch-adapter'

/** Observes a live failed Antigravity terminal turn for suspension marking and telemetry. */
export function observeAntigravityTerminalSuspension(input: {
  isRetry: boolean
  isTurnEnd: boolean
  isRemote: boolean
  row: AgentStatusIpcPayload | null
  paneKey: string
  adapter: () => AutomaticSwitchAdapter | undefined
}): void {
  const { isRetry, isTurnEnd, isRemote, row, paneKey, adapter } = input
  if (
    isRetry ||
    !isTurnEnd ||
    row?.agentType !== 'antigravity' ||
    row.isReplay ||
    row.restoredUnconfirmed ||
    row.mainAgent?.outcome !== 'failure' ||
    row.turnEndDisposition === 'ambiguous'
  ) {
    return
  }
  observeAntigravitySuspendedFailure(
    row.mainAgent.failure?.message,
    !isRemote && !row.connectionId,
    () => {
      const sessionId = row.providerSession?.id
      if (!sessionId) {
        return undefined
      }
      const terminal = adapter()?.terminal
      const pane = terminal?.paneForKey?.(paneKey)
      if (!pane || (pane.session?.id && pane.session.id !== sessionId)) {
        return undefined
      }
      return terminal?.paneAccountForSession?.(pane, sessionId)
    }
  )
}
