import { randomUUID } from 'node:crypto'
import { readFile, writeFile, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { throwIfSignalAborted } from '../../../../shared/concurrency/abort-signal-reason'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { renameWithWindowsRetry } from '../../../filesystem/windows-rename-retry'
import { withFileTransactionLock } from '../../../filesystem/file-transaction-lock'
import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-paths'
import { isCodexAppServerRequestError } from '../../app-server/codex-app-server-request-error'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import { readRecord } from '../../app-server/codex-item-field-readers'
import { readCodexThreadId } from '../../app-server/codex-structured-thread-facts'

const PARENT_SOURCE = 'orca_dispatch_parent'
type Request = (method: string, params: Record<string, unknown>) => Promise<unknown>

async function cleanParent(request: Request, threadId: string): Promise<boolean> {
  let thread: Record<string, unknown>
  try {
    thread = readRecord(
      readRecord(await request('thread/read', { threadId, includeTurns: false })).thread
    )
  } catch (error) {
    if (
      isCodexAppServerRequestError(error) &&
      error.code === -32600 &&
      error.message.endsWith(`no rollout found for thread id ${threadId}`)
    ) {
      return false
    }
    throw error
  }
  if (
    thread.id !== threadId ||
    thread.threadSource !== PARENT_SOURCE ||
    thread.originator !== 'orca_desktop' ||
    thread.historyMode !== 'paginated' ||
    thread.attachedToThreadId != null ||
    thread.preview !== '' ||
    thread.name != null ||
    typeof thread.path !== 'string' ||
    basename(dirname(thread.path)) === 'archived_sessions'
  ) {
    return false
  }
  const page = readRecord(await request('thread/turns/list', { threadId, limit: 1 }))
  return Array.isArray(page.data) && page.data.length === 0 && !page.nextCursor
}

async function dispatchParent(marker: string, request: Request): Promise<string> {
  const saved = await readFile(marker, 'utf8').catch((error: unknown) => {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  })
  if (saved && (await cleanParent(request, saved))) {
    return saved
  }

  const parent = await request('thread/start', {
    cwd: dirname(marker),
    config: { thread_unload_delay_secs: 0 },
    historyMode: 'paginated',
    threadSource: PARENT_SOURCE
  })
  const threadId = readCodexThreadId(parent)
  if (!threadId) {
    throw new Error('Codex did not return a dispatch parent')
  }
  try {
    // A fork needs a persisted source. Do not give it a user turn or any worker's context.
    await request('thread/inject_items', {
      threadId,
      items: [
        {
          type: 'message',
          role: 'developer',
          content: [{ type: 'input_text', text: 'Orca dispatch.' }]
        }
      ]
    })
    if (!(await cleanParent(request, threadId))) {
      throw new Error('Codex did not persist a clean dispatch parent')
    }
    const temporary = `${marker}.${randomUUID()}.tmp`
    try {
      await writeFile(temporary, threadId, { mode: 0o600, flag: 'wx' })
      await renameWithWindowsRetry(temporary, marker)
    } finally {
      await rm(temporary, { force: true })
    }
    return threadId
  } finally {
    await request('thread/unsubscribe', { threadId })
  }
}

export async function openAttachedDispatch(
  connection: Pick<CodexAppServerConnection, 'request'>,
  home: string | null | undefined,
  settings: Record<string, unknown>,
  timeoutMs: number | null | undefined,
  signal?: AbortSignal
): Promise<unknown> {
  const request: Request = (method, params) => {
    throwIfSignalAborted(signal)
    return connection.request(method, params, { timeoutMs })
  }
  const marker = join(home || getSystemCodexHomePath(), '.orca-dispatch', 'parent')
  // Codex also takes the source writer lock when forking an unloaded parent.
  return withFileTransactionLock(marker, async () => {
    const threadId = await dispatchParent(marker, request)
    const result = await request('thread/fork', {
      ...settings,
      threadId,
      attachToSource: true,
      excludeTurns: true
    })
    if (readRecord(readRecord(result).thread).attachedToThreadId !== threadId) {
      throw new Error('Codex did not attach the worker to its dispatch parent')
    }
    return result
  })
}
