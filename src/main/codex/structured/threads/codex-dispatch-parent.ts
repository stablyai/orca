import { basename, dirname, resolve } from 'node:path'
import { monotonicNow } from '../../../../shared/concurrency/deadline-settle-notifier'
import { runKeyedSerializedOperation } from '../../../../shared/concurrency/keyed-serialized-operations'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../../shared/concurrency/abort-signal-reason'
import { codexRefusedThreadServer } from '../../../bots/bot-tools-codex-conflicts'
import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-paths'
import { DEFAULT_CODEX_REQUEST_TIMEOUT_MS } from '../../app-server/codex-app-server-connection'
import {
  CodexAppServerTimeoutError,
  isCodexAppServerRequestError
} from '../../app-server/codex-app-server-request-error'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import { readRecord } from '../../app-server/codex-item-field-readers'
import { readCodexThreadId } from '../../app-server/codex-structured-thread-facts'

const PARENT_SOURCE = 'orca_dispatch_parent'
const UNSUBSCRIBE_TIMEOUT_MS = 5_000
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

// Each Orca runtime creates its own sources. Only an idle source may be reused.
// Saved chats resume by their child ID and do not depend on this cache.
const idleParents = new Map<string, string>()
const starts = new Map<string, Promise<void>>()

// Only admission is timed here. Once admitted, the startup signal and individual
// requests own their deadlines. An expired waiter must never touch the cached ID.
function queueStart(
  key: string,
  timeoutMs: number | null | undefined,
  signal: AbortSignal | undefined,
  open: () => Promise<unknown>
): Promise<unknown> {
  const ms = timeoutMs === undefined ? DEFAULT_CODEX_REQUEST_TIMEOUT_MS : timeoutMs
  // The normal session startup already bounds the whole operation with its signal.
  if (signal || ms === null || !starts.has(key)) {
    return waitForPromiseWithSignal(runKeyedSerializedOperation(starts, key, open), signal)
  }
  const until = monotonicNow() + ms
  const admission = new AbortController()
  const timeout = new CodexAppServerTimeoutError(`Codex dispatch queue exceeded ${ms}ms`)
  const timer = setTimeout(() => admission.abort(timeout), ms)
  const work = runKeyedSerializedOperation(starts, key, async () => {
    clearTimeout(timer)
    if (admission.signal.aborted || monotonicNow() >= until) {
      throw timeout
    }
    return open()
  })
  return waitForPromiseWithSignal(work, admission.signal)
}

async function dispatchParent(
  home: string,
  saved: string | undefined,
  request: Request,
  unsubscribe: (threadId: string) => Promise<unknown>
): Promise<string> {
  if (saved && (await cleanParent(request, saved))) {
    return saved
  }

  const parent = await request('thread/start', {
    cwd: home,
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
    return threadId
  } finally {
    await unsubscribe(threadId)
  }
}

export async function openAttachedDispatch(
  connection: Pick<CodexAppServerConnection, 'request' | 'releaseDispatchParent'>,
  home: string | null | undefined,
  settings: Record<string, unknown>,
  timeoutMs: number | null | undefined,
  signal?: AbortSignal
): Promise<unknown> {
  const request: Request = (method, params) => {
    throwIfSignalAborted(signal)
    return connection.request(method, params, { timeoutMs })
  }
  // An aborted start can still own a subscription on a shared server.
  let reusable = true
  const unsubscribe = async (threadId: string): Promise<void> => {
    try {
      const reply = await connection.request(
        'thread/unsubscribe',
        { threadId },
        { timeoutMs: UNSUBSCRIBE_TIMEOUT_MS }
      )
      const status = readRecord(reply).status
      if (status !== 'unsubscribed' && status !== 'notLoaded' && status !== 'notSubscribed') {
        throw new Error('Unconfirmed unsubscribe')
      }
      connection.releaseDispatchParent?.(threadId)
    } catch (error) {
      // Keep the claim for lease cleanup. A verified source can still serve this
      // fork, but another chat must not borrow it while cleanup is uncertain.
      reusable = false
      console.warn(
        '[codex] Dispatch parent unsubscribe unconfirmed',
        error instanceof Error ? error.name : 'unknown'
      )
    }
  }
  const key = resolve(home || getSystemCodexHomePath())
  return queueStart(key, timeoutMs, signal, async () => {
    throwIfSignalAborted(signal)
    const saved = idleParents.get(key)
    idleParents.delete(key)
    const threadId = await waitForPromiseWithSignal(
      dispatchParent(key, saved, request, unsubscribe),
      signal
    )
    throwIfSignalAborted(signal)
    // A timed-out fork can still complete on the server. Never publish that source
    // again, even if a late reply arrives after a successor has started.
    let result: unknown
    try {
      result = await waitForPromiseWithSignal(
        request('thread/fork', {
          ...settings,
          threadId,
          attachToSource: true,
          excludeTurns: true
        }),
        signal
      )
    } catch (error) {
      // An explicit MCP configuration refusal opened nothing. Keep the source for the retry.
      if (
        reusable &&
        !signal?.aborted &&
        codexRefusedThreadServer(error, readRecord(settings.config))
      ) {
        idleParents.set(key, threadId)
      }
      throw error
    }
    throwIfSignalAborted(signal)
    const childId = readCodexThreadId(result)
    if (
      !childId?.trim() ||
      childId === threadId ||
      readRecord(readRecord(result).thread).attachedToThreadId !== threadId
    ) {
      throw new Error('Codex did not attach the worker to its dispatch parent')
    }
    if (reusable) {
      idleParents.set(key, threadId)
    }
    return result
  })
}
