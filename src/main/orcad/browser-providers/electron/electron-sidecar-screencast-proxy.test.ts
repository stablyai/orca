import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { RuntimeMetadata } from '../../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { BROWSER_UNAVAILABLE_ERROR_CODE } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { BrowserScreencastResult } from '../../../../shared/browser/runtime/runtime-browser-contracts'
import type { BrowserScreencastStartResult } from '../../../runtime/browser/screencast/browser-screencast-contracts'
import type { RuntimeBrowserCommandHost } from '../../../runtime/browser/commands/browser-command-contracts'
import { acknowledgeBrowserScreencastFrame } from '../../../runtime/browser/screencast/browser-screencast-frame-credit'
import { ElectronSidecarTabRegistry } from './electron-sidecar-tab-registry'
import {
  proxyElectronSidecarScreencast,
  startElectronSidecarScreencast
} from './electron-sidecar-screencast-proxy'
import {
  makeTempSocketDir,
  removeDir,
  requestId,
  startFakeSidecarServer,
  waitFor,
  type FakeSidecarResponder
} from './electron-sidecar-stream-test-server'

const cleanups: (() => void)[] = []
afterEach(() => {
  while (cleanups.length) {
    cleanups.pop()!()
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
  const dir = makeTempSocketDir('orca-screencast-proxy')
  cleanups.push(() => removeDir(dir))
  return await startFakeSidecarServer(join(dir, 'sidecar.sock'), respond)
}

function createFakeHost(workspaceId = 'wt_1'): RuntimeBrowserCommandHost {
  const host = {
    resolveBrowserWorkspace: async (_selector: string) => ({ id: workspaceId })
  }
  // The proxy only calls resolveBrowserWorkspace; every other member is unreachable in these tests.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal fake for the one host method the proxy touches.
  return host as RuntimeBrowserCommandHost
}

const readyResult = {
  type: 'ready',
  subscriptionId: 'sub_1',
  browserPageId: 'sidecar-page-1',
  format: 'jpeg',
  tab: { browserPageId: 'sidecar-page-1', index: 0, active: true },
  frameAck: true
}

const frameLine = (id: string, bytes: string): string =>
  JSON.stringify({ id, ok: true, binary: Buffer.from(bytes).toString('base64') })

const eventLine = (id: string, result: Record<string, unknown>): string =>
  JSON.stringify({ id, ok: true, result, streaming: true })

describe('proxyElectronSidecarScreencast', () => {
  it('translates the requested page id to the sidecar page id and back in ready', async () => {
    const sidecar = await startFakeSidecar((request, socket) => {
      socket.write(
        `${JSON.stringify({ id: request.id, ok: true, result: readyResult, streaming: true })}\n`
      )
    })
    const tabs = new ElectronSidecarTabRegistry()
    tabs.register('sidecar-page-1', 'logical-page-1')

    const binaryFrames: Uint8Array[] = []
    const result = await startElectronSidecarScreencast(
      { page: 'logical-page-1' },
      {
        metadata: metadataFor(sidecar.endpoint),
        tabs,
        host: createFakeHost(),
        sendBinary: (bytes) => {
          binaryFrames.push(bytes)
          return true
        },
        emit: () => {}
      }
    )

    expect(sidecar.requests[0]).toMatchObject({
      method: 'browser.screencast',
      params: { page: 'sidecar-page-1' },
      stream: true
    })
    expect(result.ready.browserPageId).toBe('logical-page-1')
    expect(result.ready.tab.browserPageId).toBe('logical-page-1')
    result.session.stop()
    await result.session.done
  })

  it('rewrites driver event page ids through the tab registry', async () => {
    const sidecar = await startFakeSidecar((request, socket) => {
      const id = requestId(request)
      socket.write(`${JSON.stringify({ id, ok: true, result: readyResult, streaming: true })}\n`)
      socket.write(
        `${eventLine(id, { type: 'driver', browserPageId: 'sidecar-page-1', x: 1, y: 2 })}\n`
      )
    })
    const tabs = new ElectronSidecarTabRegistry()
    tabs.register('sidecar-page-1', 'logical-page-1')

    const emitted: BrowserScreencastResult[] = []
    const result = await startElectronSidecarScreencast(
      { page: 'logical-page-1' },
      {
        metadata: metadataFor(sidecar.endpoint),
        tabs,
        host: createFakeHost(),
        sendBinary: () => true,
        emit: (event) => emitted.push(event)
      }
    )
    result.startViewerEvents()
    await waitFor(() => emitted.length >= 1)
    expect(emitted[0]).toMatchObject({ type: 'driver', browserPageId: 'logical-page-1' })
    result.session.stop()
    await result.session.done
  })

  it('forwards viewer frame acks to the sidecar over the stream socket', async () => {
    const sidecar = await startFakeSidecar((request, socket) => {
      if (request.method === 'browser.screencast.ack') {
        socket.write(`${JSON.stringify({ id: request.id, ok: true, result: { acked: true } })}\n`)
        return
      }
      socket.write(
        `${JSON.stringify({ id: request.id, ok: true, result: readyResult, streaming: true })}\n`
      )
    })
    const tabs = new ElectronSidecarTabRegistry()
    tabs.register('sidecar-page-1', 'logical-page-1')

    const result = await startElectronSidecarScreencast(
      { page: 'logical-page-1' },
      {
        metadata: metadataFor(sidecar.endpoint),
        tabs,
        host: createFakeHost(),
        sendBinary: () => true,
        emit: () => {}
      }
    )

    expect(acknowledgeBrowserScreencastFrame('sub_1', undefined, 5)).toBe(true)
    await waitFor(() =>
      sidecar.requests.some(
        (request) =>
          request.method === 'browser.screencast.ack' &&
          JSON.stringify(request.params) === JSON.stringify({ subscriptionId: 'sub_1', seq: 5 })
      )
    )
    result.session.stop()
    await result.session.done
  })

  it('holds frames until flushPendingFrame opens the gate', async () => {
    const sidecar = await startFakeSidecar((request, socket) => {
      const id = requestId(request)
      socket.write(
        `${JSON.stringify({ id, ok: true, result: readyResult, streaming: true })}\n${frameLine(id, 'first-frame')}\n`
      )
    })
    const tabs = new ElectronSidecarTabRegistry()
    tabs.register('sidecar-page-1', 'logical-page-1')

    const binaryFrames: Uint8Array[] = []
    const result = await startElectronSidecarScreencast(
      { page: 'logical-page-1' },
      {
        metadata: metadataFor(sidecar.endpoint),
        tabs,
        host: createFakeHost(),
        sendBinary: (bytes) => {
          binaryFrames.push(bytes)
          return true
        },
        emit: () => {}
      }
    )

    expect(binaryFrames).toHaveLength(0)
    result.flushPendingFrame()
    expect(binaryFrames).toHaveLength(1)
    expect(Buffer.from(binaryFrames[0]!).toString()).toBe('first-frame')
    result.session.stop()
    await result.session.done
  })

  it('buffers viewer events until startViewerEvents opens the gate', async () => {
    const sidecar = await startFakeSidecar((request, socket) => {
      const id = requestId(request)
      socket.write(
        `${JSON.stringify({ id, ok: true, result: readyResult, streaming: true })}\n${eventLine(id, { type: 'contextMenu', x: 3, y: 4 })}\n`
      )
    })
    const tabs = new ElectronSidecarTabRegistry()
    tabs.register('sidecar-page-1', 'logical-page-1')

    const emitted: BrowserScreencastResult[] = []
    const result = await startElectronSidecarScreencast(
      { page: 'logical-page-1' },
      {
        metadata: metadataFor(sidecar.endpoint),
        tabs,
        host: createFakeHost(),
        sendBinary: () => true,
        emit: (event) => emitted.push(event)
      }
    )

    expect(emitted).toHaveLength(0)
    result.startViewerEvents()
    expect(emitted).toHaveLength(1)
    expect(emitted[0]).toMatchObject({ type: 'contextMenu' })
    result.session.stop()
    await result.session.done
  })

  it('tears the stream down on stop and settles done', async () => {
    let socketClosed = false
    const sidecar = await startFakeSidecar((request, socket) => {
      socket.on('close', () => {
        socketClosed = true
      })
      socket.write(
        `${JSON.stringify({ id: request.id, ok: true, result: readyResult, streaming: true })}\n`
      )
    })
    const tabs = new ElectronSidecarTabRegistry()
    tabs.register('sidecar-page-1', 'logical-page-1')

    const result = await startElectronSidecarScreencast(
      { page: 'logical-page-1' },
      {
        metadata: metadataFor(sidecar.endpoint),
        tabs,
        host: createFakeHost(),
        sendBinary: () => true,
        emit: () => {}
      }
    )

    result.session.stop()
    await result.session.done
    await waitFor(() => socketClosed)
  })

  it('resolves the worktree selector before requiring the page', async () => {
    const sidecar = await startFakeSidecar((request, socket) => {
      socket.write(
        `${JSON.stringify({ id: request.id, ok: true, result: readyResult, streaming: true })}\n`
      )
    })
    const tabs = new ElectronSidecarTabRegistry()
    tabs.register('sidecar-page-1', 'logical-page-1', 'wt_selected')

    const result = await startElectronSidecarScreencast(
      { worktree: 'selector-1', page: 'logical-page-1' },
      {
        metadata: metadataFor(sidecar.endpoint),
        tabs,
        host: createFakeHost('wt_selected'),
        sendBinary: () => true,
        emit: () => {}
      }
    )
    expect(result.ready.subscriptionId).toBe('sub_1')
    result.session.stop()
    await result.session.done
  })

  it('refuses the command surface when the sidecar metadata is gone', async () => {
    const tabs = new ElectronSidecarTabRegistry()
    await expect(
      proxyElectronSidecarScreencast(createFakeHost(), null, tabs, [
        { page: 'logical-page-1' },
        { sendBinary: () => true }
      ])
    ).rejects.toMatchObject({ code: BROWSER_UNAVAILABLE_ERROR_CODE })
  })

  it('proxies through the command surface with viewer callbacks', async () => {
    const sidecar = await startFakeSidecar((request, socket) => {
      const id = requestId(request)
      socket.write(
        `${JSON.stringify({ id, ok: true, result: readyResult, streaming: true })}\n${frameLine(id, 'proxied-frame')}\n`
      )
    })
    const tabs = new ElectronSidecarTabRegistry()
    tabs.register('sidecar-page-1', 'logical-page-1')

    const binaryFrames: Uint8Array[] = []
    const emitted: BrowserScreencastResult[] = []
    const pending = proxyElectronSidecarScreencast(
      createFakeHost(),
      metadataFor(sidecar.endpoint),
      tabs,
      [
        { page: 'logical-page-1' },
        {
          sendBinary: (bytes) => {
            binaryFrames.push(bytes)
            return true
          },
          emit: (event) => emitted.push(event)
        }
      ]
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the command surface returns the start result the proxy built.
    const result = (await pending) as BrowserScreencastStartResult
    result.flushPendingFrame()
    expect(Buffer.from(binaryFrames[0]!).toString()).toBe('proxied-frame')
    result.session.stop()
    await result.session.done
  })
})
