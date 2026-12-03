import SyncDatabase from '../../../sqlite/sync-database'
import { readRecord, readString } from '../../app-server/codex-item-field-readers'
import { readCodexSubagentAssignmentFiles } from '../rollouts/codex-subagent-assignment-read'
import { findNewestCodexStateDbPath, resolveCodexSqliteHome } from './codex-state-db'
import { toWindowsWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { admitWslTranscriptPath } from '../../../native-chat/transcript-filesystem/wsl-transcript-running-admission'

/** One indexed thread lookup in the pinned home, never a rollout walk or a provider launch. */
function indexedRolloutPath(codexHome: string, threadId: string): string | null {
  const path = findNewestCodexStateDbPath(resolveCodexSqliteHome(codexHome))
  if (!path) {
    return null
  }
  const db = new SyncDatabase(path, { readonly: true, fileMustExist: true, timeout: 250 })
  try {
    return readString(
      readRecord(db.prepare('SELECT rollout_path FROM threads WHERE id=?').get(threadId)),
      'rollout_path'
    )
  } finally {
    db.close()
  }
}

export async function readIndexedCodexSubagentAssignment(input: {
  childThreadId: string
  parentThreadId: string
  codexHome: string
  wslDistro: string | null
  signal: AbortSignal
}) {
  input.signal.throwIfAborted()
  const home =
    process.platform === 'win32' && input.wslDistro && input.codexHome.startsWith('/')
      ? toWindowsWslUncPath(input.codexHome, input.wslDistro)
      : input.codexHome
  await admitWslTranscriptPath(home)
  input.signal.throwIfAborted()
  const childPath = indexedRolloutPath(home, input.childThreadId)
  return childPath
    ? readCodexSubagentAssignmentFiles({
        ...input,
        childPath,
        parentPath: async () => indexedRolloutPath(home, input.parentThreadId)
      })
    : null
}
