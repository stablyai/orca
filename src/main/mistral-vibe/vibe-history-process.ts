import { vibeHistoryPages } from './vibe-history-pages'
import { spawnProcess } from '@orca/process-host'
import { setTimeout as delay } from 'node:timers/promises'
import { createIncrementalNdjsonFramer } from '../../shared/json-stream/main-process-ndjson-framer'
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

/** Passive history reads never attach a session or authorize agent callbacks. */
export async function readVibeHistoryProcess(
  command: string,
  home: string,
  env: NodeJS.ProcessEnv,
  sessionId: string,
  signal: AbortSignal,
  readSession = false
): Promise<VibeObject[]> {
  signal.throwIfAborted()
  const child = spawnProcess({ program: command, args: [], cwd: home, env })
  const exited = new Promise<boolean>((resolve) => child.once('close', () => resolve(true)))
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
    () => fail(new Error('Invalid or oversized Vibe history response'))
  )
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (text: string) => framer.feed(text))
  child.stderr.resume()
  child.on('error', fail)
  child.on('close', () => fail(new Error('Vibe history reader closed')))
  for (const stream of [child.stdin, child.stdout, child.stderr]) {
    stream.on('error', fail)
  }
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
  const stop = async (): Promise<void> => {
    child.stdin.end()
    if (!(await Promise.race([exited, delay(2_000, false, { ref: false })]))) {
      child.kill('SIGKILL')
      if (!(await Promise.race([exited, delay(2_000, false, { ref: false })]))) {
        throw new VibeHistoryExitUnprovenError('Vibe history reader did not stop')
      }
    }
  }
  try {
    await request('initialize', {
      clientInfo: { name: 'orca-history', version: '1' },
      capabilities: {}
    })
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'initialized', params: {} })}\n`)
    const session = readSession
      ? vibeObject(
          vibeObject(
            vibeObject(await request('session/read', { sessionId, history: null, turns: null }))
              .state
          ).session
        )
      : undefined
    if (session && session.id !== sessionId) {
      throw new Error('Vibe returned another session')
    }
    const turns = new Set<string>()
    const entries: VibeObject[] = []
    for await (const items of vibeHistoryPages(request, sessionId)) {
      if (session) {
        for (const entry of items) {
          if (typeof entry.turnId === 'string') {
            turns.add(entry.turnId)
          }
        }
      } else {
        entries.push(...items)
      }
    }
    return session ? [{ session, turns: [...turns] }] : entries
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof SyntaxError) {
      throw new Error('Invalid Vibe history response', { cause: error })
    }
    throw error
  } finally {
    signal.removeEventListener('abort', abort)
    await stop()
  }
}

export class VibeHistoryExitUnprovenError extends Error {}
