import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IpcMainEvent } from 'electron'
import {
  TERMINAL_RESIZE_ROUNDTRIP_BREADCRUMBS,
  type PtyResizeAckPayload
} from '../../../../shared/terminal/pty/diagnostics/pty-resize-roundtrip-diagnostics'
import { NOTIFY_PREFIX } from '../../../daemon/protocol/daemon-rpc-contract'
import { DaemonRequestRouter } from '../../../daemon/server/daemon-request-router'
import {
  resizePtyProviderWithAck,
  type IPtyProvider,
  type PtyResizeAckResult
} from '../../../providers/pty/provider-contract'
import { mainDeliveryBreadcrumbs } from '../delivery/debug'
import { ptySizes } from '../delivery/visibility-state'
import { getLocalPtyProvider, setLocalPtyProvider } from '../provider/registry'
import { setPtyHostBindings } from '../pty-host-bindings'
import type { PtyIpcSession } from '../session'
import { installPtyResizeVisibilityIpc } from './resize-visibility'

type IpcListener = (event: IpcMainEvent, ...args: unknown[]) => void

function makeProviderStub(stub: {
  resize: (id: string, cols: number, rows: number) => void
  resizeWithAck?: (
    id: string,
    cols: number,
    rows: number
  ) => PtyResizeAckResult | Promise<PtyResizeAckResult>
}): IPtyProvider {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: pty:resize reads only resize and optional resizeWithAck.
  return stub as unknown as IPtyProvider
}

function makeResizeEvent(acks: PtyResizeAckPayload[], destroyed = false): IpcMainEvent {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: pty:resize reads only event.sender.isDestroyed and event.sender.send.
  return {
    sender: {
      isDestroyed: () => destroyed,
      send: (channel: string, payload: PtyResizeAckPayload) => {
        if (channel === 'pty:resizeAck') {
          acks.push(payload)
        }
      }
    }
  } as unknown as IpcMainEvent
}

function createTestIpcHarness(): {
  emitResize: (
    args: { id: string; cols: number; rows: number; traceId?: number },
    opts?: { destroyed?: boolean }
  ) => PtyResizeAckPayload[]
} {
  const listeners = new Map<string, IpcListener[]>()
  setPtyHostBindings({
    ipc: {
      handle: () => {},
      on: (channel, listener) => {
        const list = listeners.get(channel) ?? []
        list.push(listener)
        listeners.set(channel, list)
      },
      removeHandler: () => {},
      removeAllListeners: (channel) => {
        listeners.delete(channel)
      }
    }
  })

  return {
    emitResize: (args, opts) => {
      const acks: PtyResizeAckPayload[] = []
      const event = makeResizeEvent(acks, opts?.destroyed === true)
      for (const listener of listeners.get('pty:resize') ?? []) {
        listener(event, args)
      }
      return acks
    }
  }
}

function createMinimalSession(overrides?: {
  suppressed?: boolean
  onExternalPtyResize?: ReturnType<typeof vi.fn>
}): PtyIpcSession {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: pty:resize reads only these runtime methods and mainWindow.
  return {
    runtime: {
      isResizeSuppressed: () => overrides?.suppressed === true,
      getDriver: () => ({ kind: 'desktop' }),
      isRemoteDesktopResizeDriven: () => false,
      recordRemoteDesktopHostReclaimTarget: vi.fn(),
      onExternalPtyResize: overrides?.onExternalPtyResize ?? vi.fn()
    },
    mainWindow: null
  } as unknown as PtyIpcSession
}

function makeDaemonRouter(
  hostResize: (id: string, cols: number, rows: number) => boolean
): DaemonRequestRouter {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resize routing reads only connections.get and host.resize.
  return new DaemonRequestRouter({
    connections: new Map(),
    host: { resize: hostResize }
  } as unknown as ConstructorParameters<typeof DaemonRequestRouter>[0])
}

describe('main and daemon terminal resize round-trip timing', () => {
  const originalProvider = getLocalPtyProvider()

  beforeEach(() => {
    mainDeliveryBreadcrumbs.reset()
    ptySizes.clear()
  })

  afterEach(() => {
    setLocalPtyProvider(originalProvider)
    setPtyHostBindings({})
    mainDeliveryBreadcrumbs.reset()
    ptySizes.clear()
  })

  it('keeps steady-state resize fire-and-forget with zero breadcrumbs and no ack', () => {
    const resize = vi.fn()
    const resizeWithAck = vi.fn()
    setLocalPtyProvider(makeProviderStub({ resize, resizeWithAck }))
    const { emitResize } = createTestIpcHarness()
    installPtyResizeVisibilityIpc(createMinimalSession())

    const acks = emitResize({ id: '/repo@@pty-1', cols: 100, rows: 30 })

    expect(resize).toHaveBeenCalledWith('/repo@@pty-1', 100, 30)
    expect(resizeWithAck).not.toHaveBeenCalled()
    expect(acks).toEqual([])
    expect(mainDeliveryBreadcrumbs.snapshot()).toEqual([])
  })

  it('records markers in order and keeps concurrent traceIds distinct', async () => {
    const resize = vi.fn()
    const resolvers: (() => void)[] = []
    const resizeWithAck = vi.fn(
      (id: string): Promise<PtyResizeAckResult> =>
        new Promise((resolve) => {
          resolvers.push(() =>
            resolve({
              via: 'daemon',
              applied: id !== '/Users/dev/repo@@pty-closed-sub',
              daemonReceivedAtMs: 1_700_000_000_000,
              daemonApplyMs: 1.8
            })
          )
        })
    )
    setLocalPtyProvider(makeProviderStub({ resize, resizeWithAck }))
    const { emitResize } = createTestIpcHarness()
    installPtyResizeVisibilityIpc(createMinimalSession())

    const acksA = emitResize({ id: '/Users/dev/repo@@pty-2', cols: 120, rows: 40, traceId: 7 })
    const acksB = emitResize({
      id: '/Users/dev/repo@@pty-closed-sub',
      cols: 120,
      rows: 40,
      traceId: 8
    })
    for (const resolve of resolvers) {
      resolve()
    }
    await vi.waitFor(() => {
      expect(acksA).toHaveLength(1)
      expect(acksB).toHaveLength(1)
    })

    expect(resize).not.toHaveBeenCalled()
    expect(mainDeliveryBreadcrumbs.snapshot().map((e) => [e.kind, e.detail?.traceId])).toEqual([
      [TERMINAL_RESIZE_ROUNDTRIP_BREADCRUMBS.received, 7],
      [TERMINAL_RESIZE_ROUNDTRIP_BREADCRUMBS.received, 8],
      [TERMINAL_RESIZE_ROUNDTRIP_BREADCRUMBS.applied, 7],
      [TERMINAL_RESIZE_ROUNDTRIP_BREADCRUMBS.ackSent, 7],
      [TERMINAL_RESIZE_ROUNDTRIP_BREADCRUMBS.applied, 8],
      [TERMINAL_RESIZE_ROUNDTRIP_BREADCRUMBS.ackSent, 8]
    ])
    expect(acksA[0]).toMatchObject({
      id: '/Users/dev/repo@@pty-2',
      traceId: 7,
      applied: true,
      via: 'daemon',
      daemonReceivedAtMs: 1_700_000_000_000,
      daemonApplyMs: 1.8
    })
    expect(acksB[0]).toMatchObject({
      id: '/Users/dev/repo@@pty-closed-sub',
      traceId: 8,
      applied: false,
      via: 'daemon',
      reason: 'pty-not-applied'
    })
  })

  it('handles fallback throws, daemon errors, destroyed senders, and suppression', async () => {
    const onExternalPtyResize = vi.fn()
    const throwingLocal = makeProviderStub({
      resize: () => {
        throw new Error('local resize failed')
      }
    })
    const degradedWrapper = makeProviderStub({
      resize: (id, cols, rows) => throwingLocal.resize(id, cols, rows),
      resizeWithAck: (id, cols, rows) => resizePtyProviderWithAck(throwingLocal, id, cols, rows)
    })
    setLocalPtyProvider(degradedWrapper)
    const { emitResize } = createTestIpcHarness()
    installPtyResizeVisibilityIpc(createMinimalSession({ onExternalPtyResize }))

    const fallbackFailAcks = emitResize({
      id: '/repo@@pty-degraded',
      cols: 80,
      rows: 24,
      traceId: 9
    })
    expect(ptySizes.has('/repo@@pty-degraded')).toBe(false)
    expect(onExternalPtyResize).not.toHaveBeenCalled()
    expect(fallbackFailAcks).toHaveLength(1)
    expect(fallbackFailAcks[0]).toMatchObject({
      traceId: 9,
      applied: false,
      via: 'local',
      reason: 'provider-error'
    })

    mainDeliveryBreadcrumbs.reset()
    setLocalPtyProvider(
      makeProviderStub({
        resize: vi.fn(),
        resizeWithAck: vi.fn(async () => {
          throw new Error('daemon disconnected')
        })
      })
    )
    const failAcks = emitResize({ id: '/repo@@pty-dead', cols: 80, rows: 24, traceId: 10 })
    await vi.waitFor(() => {
      expect(failAcks).toHaveLength(1)
    })
    expect(failAcks[0]).toMatchObject({
      traceId: 10,
      applied: false,
      via: 'daemon',
      reason: 'provider-error'
    })

    mainDeliveryBreadcrumbs.reset()
    setLocalPtyProvider(makeProviderStub({ resize: vi.fn() }))
    const destroyedAcks = emitResize(
      { id: '/repo@@pty-closed', cols: 80, rows: 24, traceId: 11 },
      { destroyed: true }
    )
    expect(destroyedAcks).toEqual([])
    expect(mainDeliveryBreadcrumbs.snapshot().map((entry) => entry.kind)).toEqual([
      TERMINAL_RESIZE_ROUNDTRIP_BREADCRUMBS.received,
      TERMINAL_RESIZE_ROUNDTRIP_BREADCRUMBS.applied
    ])

    mainDeliveryBreadcrumbs.reset()
    const suppressedResize = vi.fn()
    setLocalPtyProvider(makeProviderStub({ resize: suppressedResize }))
    installPtyResizeVisibilityIpc(createMinimalSession({ suppressed: true }))
    const suppressedAcks = emitResize({ id: '/repo@@pty-sup', cols: 80, rows: 24, traceId: 12 })
    expect(suppressedResize).not.toHaveBeenCalled()
    expect(suppressedAcks).toHaveLength(1)
    expect(suppressedAcks[0]).toMatchObject({ traceId: 12, applied: false, reason: 'suppressed' })
  })

  it('measures daemon apply timing and applied state on request-mode resize RPCs', async () => {
    const hostResize = vi.fn(() => true)
    const router = makeDaemonRouter(hostResize)

    const notifyResult = await router.route('client-1', {
      id: `${NOTIFY_PREFIX}1`,
      type: 'resize',
      payload: { sessionId: 'pty-1', cols: 90, rows: 25 }
    })
    expect(notifyResult).toEqual({})

    const timedResult = await router.route('client-1', {
      id: 'req-2',
      type: 'resize',
      payload: { sessionId: 'pty-1', cols: 91, rows: 26 }
    })
    expect(timedResult).toMatchObject({
      applied: true,
      daemonReceivedAtMs: expect.any(Number),
      daemonApplyMs: expect.any(Number)
    })

    hostResize.mockReturnValueOnce(false)
    const notAppliedResult = await router.route('client-1', {
      id: 'req-3',
      type: 'resize',
      payload: { sessionId: 'pty-1', cols: 91, rows: 26 }
    })
    expect(notAppliedResult).toMatchObject({ applied: false })
  })
})
