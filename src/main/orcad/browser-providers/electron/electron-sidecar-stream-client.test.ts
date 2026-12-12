import { chmodSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { RuntimeMetadata } from '../../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { BROWSER_UNAVAILABLE_ERROR_CODE } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { BrowserError } from '../../../browser/browser-error'
import { SHORT_DAEMON_SOCKET_DIR_PREFIX } from '../../../daemon/endpoint/publication/daemon-socket-endpoint-path'
import { openOrcadSidecarStream } from './electron-sidecar-stream-client'
import {
  makeTempSocketDir,
  requestId,
  startFakeSidecarServer,
  waitFor,
  type FakeSidecarResponder
} from './electron-sidecar-stream-test-server'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  while (cleanups.length) {
    await cleanups.pop()!()
  }
})

function metadataFor(endpoint: string): RuntimeMetadata {
  return {
    runtimeId: 'test-runtime',
    pid: process.pid,
    transports: [{ kind: 'unix', endpoint }],
    authToken: 'test-token',
    startedAt: 1_700_000_000_000
  }
}

async function startFakeSidecar(respond: FakeSidecarResponder) {
  const dir = makeTempSocketDir('ocss-')
  const sidecar = await startFakeSidecarServer(join(dir, 'sidecar.sock'), respond)
  // The disposer destroys sockets, closes the server and removes the temp dir in one step.
  cleanups.push(() => sidecar.dispose())
  return sidecar
}

// A relocated socket dir under the real daemon root; the root itself is left untouched.
// The root must use the production prefix, or the privacy check never applies to the path.
function createRelocatedSocketDir(hash: string, mode: number): string {
  const uid = process.getuid?.()
  if (uid === undefined) {
    throw new Error('uid unavailable')
  }
  const daemonRoot = `${SHORT_DAEMON_SOCKET_DIR_PREFIX}${uid}`
  const hashDir = join(daemonRoot, hash)
  mkdirSync(daemonRoot, { mode: 0o700, recursive: true })
  mkdirSync(hashDir, { mode, recursive: true })
  chmodSync(hashDir, mode)
  cleanups.push(() => rmSync(hashDir, { force: true, recursive: true }))
  return hashDir
}

const readyFrame = (id: string): Record<string, unknown> => ({
  id,
  ok: true,
  result: { type: 'ready', subscriptionId: 'sub_1', frameAck: true },
  streaming: true
})

const noHandlers = { onEvent: () => {}, onFrame: () => {}, onEnd: () => {} }

describe('openOrcadSidecarStream', () => {
  it('resolves at ready, decodes binary frames, forwards events, and ends on the end event', async () => {
    const sidecar = await startFakeSidecar((request, socket) => {
      const id = requestId(request)
      socket.write(`${JSON.stringify(readyFrame(id))}\n`)
      socket.write(
        `${JSON.stringify({ id, ok: true, binary: Buffer.from('frame-bytes').toString('base64') })}\n`
      )
      socket.write(
        `${JSON.stringify({ id, ok: true, result: { type: 'pointer', x: 4 }, streaming: true })}\n`
      )
      socket.write(
        `${JSON.stringify({ id, ok: true, result: { type: 'end' }, streaming: true })}\n`
      )
    })

    const events: Record<string, unknown>[] = []
    const frames: Uint8Array[] = []
    let ended = false
    const { stream, ready } = await openOrcadSidecarStream(
      metadataFor(sidecar.endpoint),
      'browser.screencast',
      { page: 'page_1' },
      {
        onEvent: (event) => events.push(event),
        onFrame: (bytes) => frames.push(bytes),
        onEnd: () => {
          ended = true
        }
      }
    )

    expect(ready).toMatchObject({ type: 'ready', subscriptionId: 'sub_1', frameAck: true })
    expect(sidecar.requests[0]).toMatchObject({
      method: 'browser.screencast',
      params: { page: 'page_1' },
      stream: true,
      authToken: 'test-token'
    })
    await waitFor(() => frames.length >= 1 && events.length >= 1 && ended)
    expect(Buffer.from(frames[0]!).toString()).toBe('frame-bytes')
    expect(events).toEqual([{ type: 'pointer', x: 4 }])
    stream.close()
  })

  it('rejects the open with the sidecar error when it fails before ready', async () => {
    const sidecar = await startFakeSidecar((request, socket) => {
      socket.write(
        `${JSON.stringify({
          id: request.id,
          ok: false,
          error: { code: 'browser_screencast_unavailable', message: 'no offscreen backend' }
        })}\n`
      )
    })

    await expect(
      openOrcadSidecarStream(metadataFor(sidecar.endpoint), 'browser.screencast', {}, noHandlers)
    ).rejects.toMatchObject({
      code: 'browser_screencast_unavailable',
      message: 'no offscreen backend'
    })
  })

  it('rejects the open when the socket closes before ready', async () => {
    const sidecar = await startFakeSidecar((_request, socket) => {
      socket.destroy()
    })

    await expect(
      openOrcadSidecarStream(metadataFor(sidecar.endpoint), 'browser.screencast', {}, noHandlers)
    ).rejects.toMatchObject({ code: BROWSER_UNAVAILABLE_ERROR_CODE })
  })

  it('ends the stream when the socket closes after ready', async () => {
    const sidecar = await startFakeSidecar((request, socket) => {
      socket.write(`${JSON.stringify(readyFrame(requestId(request)))}\n`)
      socket.destroy()
    })

    let ended = false
    const { stream } = await openOrcadSidecarStream(
      metadataFor(sidecar.endpoint),
      'browser.screencast',
      {},
      { ...noHandlers, onEnd: () => (ended = true) }
    )
    await waitFor(() => ended)
    stream.close()
  })

  it('answers unary requests on the same stream socket', async () => {
    const sidecar = await startFakeSidecar((request, socket) => {
      if (request.method === 'browser.screencast.ack') {
        socket.write(`${JSON.stringify({ id: request.id, ok: true, result: { acked: true } })}\n`)
        return
      }
      socket.write(`${JSON.stringify(readyFrame(requestId(request)))}\n`)
    })

    const { stream } = await openOrcadSidecarStream(
      metadataFor(sidecar.endpoint),
      'browser.screencast',
      {},
      noHandlers
    )
    const result = await stream.sendUnary('browser.screencast.ack', { seq: 7 })
    expect(result).toEqual({ acked: true })
    expect(sidecar.requests[1]).toMatchObject({
      method: 'browser.screencast.ack',
      params: { seq: 7 }
    })
    stream.close()
  })

  it('refuses metadata without a local transport', async () => {
    const metadata = metadataFor('/unused')
    metadata.transports = [{ kind: 'websocket', endpoint: 'ws://127.0.0.1:1' }]
    await expect(
      openOrcadSidecarStream(metadata, 'browser.screencast', {}, noHandlers)
    ).rejects.toMatchObject({ code: BROWSER_UNAVAILABLE_ERROR_CODE })
  })

  it.skipIf(process.platform === 'win32')(
    'refuses a relocated socket whose daemon directory is not private',
    async () => {
      const hashDir = createRelocatedSocketDir('abcdef123456', 0o777)
      // A live listener at the planted path: if the privacy check were skipped the open would
      // connect and resolve, so this rejection proves the check runs before createConnection.
      const sidecar = await startFakeSidecarServer(
        join(hashDir, 'planted.sock'),
        (request, socket) => {
          socket.write(`${JSON.stringify(readyFrame(requestId(request)))}\n`)
        }
      )
      cleanups.push(() => sidecar.dispose())

      await expect(
        openOrcadSidecarStream(metadataFor(sidecar.endpoint), 'browser.screencast', {}, noHandlers)
      ).rejects.toMatchObject({ code: BROWSER_UNAVAILABLE_ERROR_CODE })
    }
  )

  it.skipIf(process.platform === 'win32')(
    'connects when the relocated daemon directory is private',
    async () => {
      const hashDir = createRelocatedSocketDir('654321fedcba', 0o700)
      const sidecar = await startFakeSidecarServer(
        join(hashDir, 'sidecar.sock'),
        (request, socket) => {
          socket.write(`${JSON.stringify(readyFrame(requestId(request)))}\n`)
        }
      )
      cleanups.push(() => sidecar.dispose())

      const { stream, ready } = await openOrcadSidecarStream(
        metadataFor(sidecar.endpoint),
        'browser.screencast',
        {},
        noHandlers
      )
      expect(ready).toMatchObject({ type: 'ready' })
      stream.close()
    }
  )

  it('rejects an in-flight unary request when the stream closes after ready', async () => {
    const sidecar = await startFakeSidecar((request, socket) => {
      if (request.method === 'browser.screencast.ack') {
        return
      }
      socket.write(`${JSON.stringify(readyFrame(requestId(request)))}\n`)
    })

    const { stream } = await openOrcadSidecarStream(
      metadataFor(sidecar.endpoint),
      'browser.screencast',
      {},
      noHandlers
    )
    const ack = stream.sendUnary('browser.screencast.ack', { seq: 1 })
    await waitFor(() =>
      sidecar.requests.some((request) => request.method === 'browser.screencast.ack')
    )
    stream.close()
    await expect(ack).rejects.toMatchObject({ code: BROWSER_UNAVAILABLE_ERROR_CODE })
  })

  it('rejects a unary request the sidecar never answers once the deadline passes', async () => {
    const sidecar = await startFakeSidecar((request, socket) => {
      if (request.method === 'browser.screencast.ack') {
        return
      }
      socket.write(`${JSON.stringify(readyFrame(requestId(request)))}\n`)
    })

    const { stream } = await openOrcadSidecarStream(
      metadataFor(sidecar.endpoint),
      'browser.screencast',
      {},
      noHandlers
    )
    // A short deadline stands in for the 90s backstop; the sidecar stays silent.
    const ack = stream.sendUnary('browser.screencast.ack', { seq: 1 }, 50)
    await expect(ack).rejects.toMatchObject({ code: 'browser_timeout' })
    stream.close()
  })

  it('cancels the sidecar connection when the caller aborts before ready', async () => {
    let requestSeen = false
    const sidecar = await startFakeSidecar(() => {
      // Accept and record the request but never answer, so the stream stays pre-ready.
      requestSeen = true
    })

    const controller = new AbortController()
    const opening = openOrcadSidecarStream(
      metadataFor(sidecar.endpoint),
      'browser.screencast',
      {},
      noHandlers,
      30_000,
      controller.signal
    )
    await waitFor(() => requestSeen)
    controller.abort()
    await expect(opening).rejects.toMatchObject({ code: BROWSER_UNAVAILABLE_ERROR_CODE })
  })

  it('rejects the open when the sidecar never becomes ready in time', async () => {
    const sidecar = await startFakeSidecar(() => {
      // Accept the connection but never answer.
    })

    await expect(
      openOrcadSidecarStream(
        metadataFor(sidecar.endpoint),
        'browser.screencast',
        {},
        noHandlers,
        50
      )
    ).rejects.toMatchObject({ code: 'browser_timeout' })
  })

  it('surfaces a BrowserError instance for pre-ready failures', async () => {
    const sidecar = await startFakeSidecar((_request, socket) => {
      socket.destroy()
    })
    const error = await openOrcadSidecarStream(
      metadataFor(sidecar.endpoint),
      'browser.screencast',
      {},
      noHandlers
    ).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(BrowserError)
  })
})
