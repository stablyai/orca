import { spawnProcess } from '@orca/process-host'
import { setTimeout as delay } from 'node:timers/promises'
import { createIncrementalNdjsonFramer } from '../../shared/json-stream/main-process-ndjson-framer'
import { vibeObject, vibeObjects, type VibeObject } from './vibe-wire-values'

/** Passive history reads never attach a session or authorize agent callbacks. */
export async function readVibeHistoryProcess(
  command: string,
  home: string,
  env: NodeJS.ProcessEnv,
  sessionId: string,
  signal: AbortSignal
): Promise<VibeObject[]> {
  signal.throwIfAborted()
  const child = spawnProcess({ program: command, args: [], cwd: home, env })
  const exited = new Promise<boolean>((resolve) => child.once('close', () => resolve(true)))
  let nextId = 0
  let failure: Error | undefined
  let pending:
    | { id: number; resolve: (value: unknown) => void; reject: (error: Error) => void }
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
        if (response.id !== pending?.id) {
          return
        }
        const request = pending
        if (response.error) {
          request?.reject(
            new Error(String(vibeObject(response.error).message ?? 'Vibe history read failed'))
          )
        } else {
          request?.resolve(response.result)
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
      pending = { id, resolve, reject }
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
    const entries: VibeObject[] = []
    const cursors = new Set<string>()
    let bytes = 0
    let cursor: string | undefined
    do {
      const page = vibeObject(
        await request('session/history/list', {
          sessionId,
          page: { direction: 'forward', limit: 500, ...(cursor ? { cursor } : {}) }
        })
      )
      const items = vibeObjects(page.items)
      bytes += Buffer.byteLength(JSON.stringify(items))
      if (bytes > 64 * 1024 * 1024) {
        throw new Error('Vibe conversation exceeds the history import limit')
      }
      entries.push(...items)
      cursor = typeof page.nextCursor === 'string' ? page.nextCursor : undefined
      if (cursor && cursors.has(cursor)) {
        throw new Error('Vibe repeated a history cursor')
      }
      if (cursor) {
        cursors.add(cursor)
      }
    } while (cursor)
    return entries
  } finally {
    signal.removeEventListener('abort', abort)
    await stop()
  }
}

export class VibeHistoryExitUnprovenError extends Error {}
