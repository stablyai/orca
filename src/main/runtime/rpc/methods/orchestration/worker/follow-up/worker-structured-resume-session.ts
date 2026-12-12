import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { recordWorkerResumeSession } from '../../../../../orchestration/db/dispatch-context/worker-follow-up-lineage'
import type { WorkerTerminalResourceRow } from '../../../../../orchestration/terminal-authority/release/worker-terminal-ownership'
import {
  resolveStructuredWorkerIdentity,
  structuredWorkerSession
} from '../../../../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import { resolveSessionFilePath } from '../../../../../../native-chat/session-file-resolver'
import { splitWorktreeIdForFilesystem } from '../../../../../../../shared/worktree/id'

/**
 * A chat worker's conversation has no hook rows to name it: read it from its session record, the
 * provider's own id and transcript, so a move carries it like a terminal worker's.
 */
export async function captureStructuredWorkerResumeSession(
  db: OrchestrationDb,
  resource: Pick<
    WorkerTerminalResourceRow,
    'id' | 'terminal_handle' | 'pane_key' | 'process_incarnation'
  >
): Promise<boolean> {
  const identity = resolveStructuredWorkerIdentity(resource.terminal_handle, db)
  const running = identity ? structuredWorkerSession(identity) : null
  if (running?.kind !== 'here') {
    return false
  }
  const { record } = running
  const agent = record.provider === 'claude' || record.provider === 'codex' ? record.provider : null
  const nativeId = record.providerHandleChain.at(-1)?.handle?.nativeId
  const cwd = splitWorktreeIdForFilesystem(record.location.workspaceId)?.worktreePath
  if (!agent || !nativeId || !cwd) {
    return false
  }
  const transcriptPath = await resolveSessionFilePath(agent, nativeId, { cwd })
  if (!transcriptPath) {
    return false
  }
  recordWorkerResumeSession(db, resource.id, {
    paneKey: resource.pane_key ?? '',
    processIncarnation: resource.process_incarnation ?? '',
    connectionId: null,
    agent,
    providerSession: {
      key: agent === 'claude' ? 'session_id' : 'conversation_id',
      id: nativeId,
      transcriptPath,
      cwd
    },
    observedAt: Date.now()
  })
  return true
}
