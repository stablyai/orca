import { VIBE_HISTORY_MAX_BYTES, vibeHistoryPagesNewestFirst } from './vibe-history-pages'
import type { Readable, Writable } from 'node:stream'
import { createIncrementalNdjsonFramer } from '../../../../shared/json-stream/main-process-ndjson-framer'
import { vibeObject, type VibeObject } from './vibe-wire-values'
import { VibeStoredSessionError } from './vibe-stored-session-error'

const unreadableStores = new Set([
  'invalid_session_store',
  'session_not_found',
  'store_requires_newer_reader'
])

function historyResponseError(method: string, error: VibeObject): Error {
  const message = String(error.message ?? 'Vibe history read failed')
  const data = error.data
  if (
    (method === 'session/read' || method === 'session/history/list') &&
    data &&
    typeof data === 'object' &&
    'harnessCode' in data &&
    typeof data.harnessCode === 'string' &&
    unreadableStores.has(data.harnessCode)
  ) {
    return new VibeStoredSessionError(message)
  }
  return new Error(message)
}

export type VibeHistoryRead = 'metadata' | 'projection' | 'entries' | 'projection-with-entries'

/** Passive history reads never attach a session or authorize agent callbacks. */
export async function readVibeHistoryProcess(
  child: { stdin: Writable; stdout: Readable; failed: Promise<Error> },
  sessionId: string,
  signal: AbortSignal,
  read: VibeHistoryRead
) {
  signal.throwIfAborted()
  let nextId = 0
  let failure: Error | undefined
  let pending:
    | {
        id: number
        method: string
        resolve: (value: unknown) => void
        reject: (error: Error) => void
      }
    | undefined
  const fail = (error: Error): void => {
    failure ??= error
    pending?.reject(error)
    pending = undefined
  }
  const abort = (): void => fail(new Error('Vibe history read cancelled'))
  const framer = createIncrementalNdjsonFramer(
    (record) => {
      try {
        const response = vibeObject(record)
        if (typeof response.method === 'string') {
          if (response.id !== undefined) {
            child.stdin.write(
              `${JSON.stringify({ jsonrpc: '2.0', id: response.id, error: { code: -32601, message: 'Passive history reader' } })}\n`
            )
          }
          return
        }
        if (!pending || response.id !== pending.id) {
          return
        }
        const request = pending
        if (response.error) {
          request.reject(historyResponseError(request.method, vibeObject(response.error)))
        } else {
          request.resolve(response.result)
        }
        pending = undefined
      } catch (error) {
        fail(error instanceof Error ? error : new Error(String(error)))
      }
    },
    (rejected) =>
      fail(
        rejected.kind === 'line-too-long'
          ? new VibeStoredSessionError('Vibe conversation exceeds the history response limit')
          : new Error('Invalid Vibe history response')
      ),
    // The response also carries the JSON-RPC envelope and pagination cursors.
    { maxLineBytes: VIBE_HISTORY_MAX_BYTES + 1024 * 1024 }
  )
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (text: string) => framer.feed(text))
  child.stdout.on('end', () => fail(new Error('Vibe history reader closed')))
  void child.failed.then(fail)
  signal.addEventListener('abort', abort, { once: true })
  const request = (method: string, params: unknown): Promise<unknown> => {
    signal.throwIfAborted()
    if (failure) {
      throw failure
    }
    return new Promise((resolve, reject) => {
      const id = ++nextId
      pending = { id, method, resolve, reject }
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })
  }
  try {
    await request('initialize', {
      clientInfo: { name: 'orca-history', version: '1' },
      capabilities: {}
    })
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'initialized', params: {} })}\n`)
    const session =
      read !== 'entries'
        ? vibeObject(
            vibeObject(
              vibeObject(await request('session/read', { sessionId, history: null, turns: null }))
                .state
            ).session
          )
        : undefined
    if (session && session.id !== sessionId) {
      throw new VibeStoredSessionError('Vibe returned another session')
    }
    const turns = new Set<string>()
    const pages: VibeObject[][] = []
    if (read !== 'metadata') {
      for await (const items of vibeHistoryPagesNewestFirst(request, sessionId)) {
        if (read !== 'projection') {
          pages.push(items)
        }
        if (!session) {
          continue
        }
        for (const entry of items) {
          if (typeof entry.turnId === 'string') {
            turns.add(entry.turnId)
          }
        }
      }
    }
    return { session, turns: [...turns], entries: pages.toReversed().flat() }
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof SyntaxError) {
      throw new Error('Invalid Vibe history response', { cause: error })
    }
    throw error
  } finally {
    signal.removeEventListener('abort', abort)
    signal.throwIfAborted()
  }
}
