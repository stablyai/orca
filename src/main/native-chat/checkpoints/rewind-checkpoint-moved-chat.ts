import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { runAsWslMovedChat } from '../../wsl/host-lifecycle/wsl-moved-chat-scope'
import type { StructuredAgentSessionRewindCheckpoints } from './rewind-checkpoint-host'

/** A moved project's chats keep their checkpoints while the WSL bridge is offline. */
export function rewindCheckpointsAsMovedChat(
  checkpoints: StructuredAgentSessionRewindCheckpoints,
  getRecord: (sessionId: string) => Pick<AgentSessionRecord, 'location'> | null | undefined
): StructuredAgentSessionRewindCheckpoints {
  const asChat = <T>(sessionId: string, work: () => T): T =>
    runAsWslMovedChat(getRecord(sessionId)?.location, work)
  const observeRemovedRows = checkpoints.wrapObserveCommittedRows()
  return {
    ...checkpoints,
    captureTurnBaseline: (sessionId, ...rest) =>
      asChat(sessionId, () => checkpoints.captureTurnBaseline(sessionId, ...rest)),
    checkRewindCheckpoint: (sessionId, ...rest) =>
      asChat(sessionId, () => checkpoints.checkRewindCheckpoint(sessionId, ...rest)),
    preflightRestoreForRewind: (sessionId, itemId) =>
      asChat(sessionId, () => checkpoints.preflightRestoreForRewind(sessionId, itemId)),
    restoreForRewind: (sessionId, ...rest) =>
      asChat(sessionId, () => checkpoints.restoreForRewind(sessionId, ...rest)),
    pruneAfterRewind: (sessionId, removedItemIds) =>
      asChat(sessionId, () => checkpoints.pruneAfterRewind(sessionId, removedItemIds)),
    deleteSessionCheckpoints: (sessionId) =>
      asChat(sessionId, () => checkpoints.deleteSessionCheckpoints(sessionId)),
    wrapObserveCommittedRows: (upstream) => (sessionId, journal, rows) => {
      upstream?.(sessionId, journal, rows)
      asChat(sessionId, () => observeRemovedRows(sessionId, journal, rows))
    }
  }
}
