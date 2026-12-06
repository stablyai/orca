import type Database from '../../sqlite/sync-database'
import { loadAgentSessionStoreRows } from '../../runtime/agent-session/records/agent-session-record-rows'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { getRepoIdFromWorktreeId } from '../../../shared/worktree/id'

/** True only when this build can read every saved chat and none is the local project's. */
export function journalExcludesProjectChats(
  db: Database.Database,
  repoId: string,
  priorWorkspaceIds: readonly string[]
): boolean {
  const { records } = loadAgentSessionStoreRows(db, true)
  // The loader skips rows it cannot read; a skipped chat could be the project's.
  const saved = db.prepare('SELECT COUNT(*) AS count FROM agent_session_records').get()
  const tabWithoutChat = db
    .prepare(
      `SELECT 1 FROM agent_session_tabs AS tab WHERE NOT EXISTS
        (SELECT 1 FROM agent_session_records AS chat WHERE chat.session_id = tab.session_id)`
    )
    .get()
  return (
    saved?.count === records.size &&
    !tabWithoutChat &&
    [...records.values()].every(
      ({ location: { executionHostId, workspaceId } }) =>
        executionHostId !== LOCAL_EXECUTION_HOST_ID ||
        (getRepoIdFromWorktreeId(workspaceId) !== repoId &&
          !priorWorkspaceIds.includes(workspaceId))
    )
  )
}
