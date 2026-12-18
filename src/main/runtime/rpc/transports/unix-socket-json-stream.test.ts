import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { UnixSocketTransport } from './unix-socket-transport'
import type { RpcResponse } from '../core'
import { isEndResult } from '../../../../shared/remote-runtime/control/remote-runtime-shared-control-protocol'
import type { RuntimeMetadata } from '../../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { openLocalRuntimeStream } from '../../../../cli/runtime/connection/local-stream-transport'

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function makeSocketEndpoint(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-local-stream-'))
  tempDirs.push(dir)
  return process.platform === 'win32'
    ? `\\\\.\\pipe\\orca-local-stream-${randomUUID()}`
    : join(dir, 'runtime.sock')
}

function readStringField(value: unknown, key: string): string | undefined {
  if (!value || typeof value !== 'object') {
    return undefined
  }
  const entry = new Map(Object.entries(value)).get(key)
  return typeof entry === 'string' ? entry : undefined
}

describe('local Unix socket JSON streaming round-trip', () => {
  it('streams multi-frame and >1MiB payloads past registration and aborts server signal on unsubscribe', async () => {
    const endpoint = makeSocketEndpoint()
    const kind = process.platform === 'win32' ? 'named-pipe' : 'unix'
    const transport = new UnixSocketTransport({
      endpoint,
      kind,
      allowJsonStreaming: true
    })

    let serverSignal: AbortSignal | undefined
    let pushFrame: ((result: unknown) => void) | undefined
    let endedCount = 0

    transport.onMessage(async (raw, reply, context) => {
      const parsed: unknown = JSON.parse(raw)
      const reqId = readStringField(parsed, 'id') ?? ''
      const streamFlag = parsed && typeof parsed === 'object' && 'stream' in parsed && parsed.stream
      expect(streamFlag).toBe(true)
      expect(context?.streaming).toBe(true)
      expect(context?.sendBinary).toBeUndefined()
      serverSignal = context?.signal
      pushFrame = (result: unknown) => {
        const frame: RpcResponse = {
          id: reqId,
          ok: true,
          result,
          streaming: true,
          _meta: { runtimeId: 'rt-1' }
        }
        reply(JSON.stringify(frame))
        if (isEndResult(result)) {
          endedCount += 1
          context?.endStream?.()
        }
      }
      // Return immediately (mirroring agentSession.subscribe) and emit frames asynchronously.
      queueMicrotask(() => {
        reply('{"_keepalive":true}')
        pushFrame?.({ type: 'snapshot', payload: 'x'.repeat(1_200_000) })
      })
    })

    await transport.start()
    try {
      const metadata: RuntimeMetadata = {
        runtimeId: 'rt-1',
        pid: process.pid,
        transports: [{ kind, endpoint }],
        authToken: 'secret-token',
        startedAt: 1_700_000_000_000
      }
      const received: unknown[] = []
      let secondFrameResolve: (() => void) | null = null
      const secondFrame = new Promise<void>((resolve) => {
        secondFrameResolve = resolve
      })

      const sub = await openLocalRuntimeStream<unknown>(
        metadata,
        'agentSession.subscribe',
        { sessionId: 's-1' },
        5_000,
        {
          onResponse: (response) => {
            if (!response.ok) {
              return
            }
            received.push(response.result)
            if (received.length === 1) {
              pushFrame?.({ type: 'batch', text: 'hello' })
            } else if (received.length === 2) {
              secondFrameResolve?.()
            }
          },
          onError: (err) => {
            throw err
          },
          onClose: () => {}
        }
      )

      await secondFrame
      expect(received).toHaveLength(2)
      expect(readStringField(received[0], 'payload')?.length).toBe(1_200_000)
      expect(received[1]).toEqual({ type: 'batch', text: 'hello' })
      expect(serverSignal?.aborted).toBe(false)
      expect(endedCount).toBe(0)
      expect(transport.activeJsonStreamCount()).toBe(1)

      const aborted = new Promise<void>((resolve) => {
        if (serverSignal?.aborted) {
          resolve()
        } else {
          serverSignal?.addEventListener('abort', () => resolve(), { once: true })
        }
      })
      sub.unsubscribe()
      await aborted
      expect(serverSignal?.aborted).toBe(true)
      expect(transport.activeJsonStreamCount()).toBe(0)

      const preAborted = new AbortController()
      preAborted.abort(new Error('cancelled-before-open'))
      await expect(
        openLocalRuntimeStream<unknown>(
          metadata,
          'agentSession.subscribe',
          { sessionId: 's-1' },
          5_000,
          { onResponse: () => {}, onError: () => {}, onClose: () => {} },
          undefined,
          preAborted.signal
        )
      ).rejects.toThrow('cancelled-before-open')

      const liveAbort = new AbortController()
      let closedByAbort = false
      await openLocalRuntimeStream<unknown>(
        metadata,
        'agentSession.subscribe',
        { sessionId: 's-1' },
        5_000,
        {
          onResponse: () => {},
          onError: () => {},
          onClose: () => {
            closedByAbort = true
          }
        },
        undefined,
        liveAbort.signal
      )
      liveAbort.abort()
      expect(closedByAbort).toBe(true)
    } finally {
      await transport.stop()
    }
  })
})
