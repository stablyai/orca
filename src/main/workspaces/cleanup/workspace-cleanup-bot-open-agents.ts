// Which agents in a bot workspace are still open to their user.
import { chatPaneKey } from '../../../shared/agent-session/view/chat-pane-address'
import type { RuntimeWorktreePsSummary } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import { dispatchCompletionEpoch } from '../../runtime/orchestration/db/dispatch-context/dispatch-completion-epoch'
import { sessionIdFromStructuredWorkerIncarnation } from '../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-incarnation'
import type { BotOrchestrationSnapshot } from './workspace-cleanup-bot-orchestration'
import type { BotOrchestrationRawRows } from './workspace-cleanup-bot-orchestration-queries'

export function releasedChatPanesOf(raw: BotOrchestrationRawRows): Map<string, number> {
  const releasedAtByPane = new Map<string, number>()
  for (const row of [...raw.worktreeTerminals, ...raw.dispatchTerminals]) {
    const sessionId =
      row.release_state === 'released'
        ? sessionIdFromStructuredWorkerIncarnation(row.process_incarnation)
        : null
    const releasedAt = dispatchCompletionEpoch(row.release_completed_at)
    if (sessionId !== null && releasedAt !== null) {
      const paneKey = chatPaneKey(sessionId)
      releasedAtByPane.set(paneKey, Math.max(releasedAtByPane.get(paneKey) ?? 0, releasedAt))
    }
  }
  return releasedAtByPane
}

/** A missing row does not prove a closed agent, so a saved resume counts too; a released worker's resting chat does not. */
export function hasOpenAgent(
  agents: RuntimeWorktreePsSummary['agents'],
  hasSavedAgent: boolean,
  orchestration: BotOrchestrationSnapshot
): boolean {
  const released = orchestration.status === 'ok' ? orchestration.releasedChatPanes : undefined
  return (
    hasSavedAgent ||
    agents.some(({ paneKey, stateStartedAt }) => {
      const releasedAt = released?.get(paneKey)
      // SQLite stamps whole seconds; a turn after the release is the user's own.
      return releasedAt === undefined || stateStartedAt >= releasedAt + 1000
    })
  )
}
