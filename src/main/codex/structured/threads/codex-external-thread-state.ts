import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import { DEFAULT_CODEX_REQUEST_TIMEOUT_MS } from '../../app-server/codex-app-server-connection'
import {
  codexThreadIsActive,
  readCodexTurnStatus
} from '../../app-server/codex-structured-thread-facts'
import { readRecord } from '../../app-server/codex-item-field-readers'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import type { CodexOpenedThread } from './codex-structured-thread-open'

export async function observeExternalCodexThread(
  connection: Pick<CodexAppServerConnection, 'request'>,
  opened: CodexOpenedThread,
  cwd: string,
  signal: AbortSignal
): Promise<string | null> {
  const actual = opened.thread?.cwd
  if (
    typeof actual === 'string' &&
    normalizeRuntimePathForComparison(actual) !== normalizeRuntimePathForComparison(cwd)
  ) {
    throw new Error('The external Codex thread is open in a different working directory.')
  }
  if (!codexThreadIsActive(opened.thread)) {
    return null
  }
  const page = await waitForPromiseWithSignal(
    connection.request(
      'thread/turns/list',
      { threadId: opened.threadId, sortDirection: 'desc', limit: 1 },
      { timeoutMs: DEFAULT_CODEX_REQUEST_TIMEOUT_MS }
    ),
    signal
  )
  const { data } = readRecord(page)
  const turn = readRecord(Array.isArray(data) ? data[0] : undefined)
  return readCodexTurnStatus(turn) === 'inProgress' && typeof turn.id === 'string' ? turn.id : null
}
