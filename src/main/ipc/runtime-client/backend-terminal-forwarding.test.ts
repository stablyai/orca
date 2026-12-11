import { EventEmitter } from 'node:events'
import { MessageChannel } from 'node:worker_threads'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BackendPortRpc, type BackendPort } from '../../../shared/backend/backend-port-rpc'
import {
  BACKEND_RUNTIME_CLEANUP_CONNECTION_METHOD,
  BACKEND_RUNTIME_RPC_LIMITS,
  BACKEND_RUNTIME_TERMINAL_INVOKE_METHOD,
  BACKEND_RUNTIME_TERMINAL_NOTIFY_METHOD,
  BACKEND_TERMINAL_INVOKE_CHANNELS,
  BACKEND_TERMINAL_NOTIFY_CHANNELS,
  BackendRuntimeCleanupConnectionParamsSchema,
  BackendRuntimeTerminalInvokeParamsSchema,
  BackendRuntimeTerminalNotifyParamsSchema
} from '../../../shared/backend/backend-runtime-contract'

const ipcState = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  listeners: new Map<string, ((event: unknown, ...args: unknown[]) => void)[]>(),
  windowsByContents: new WeakMap<
    object,
    EventEmitter & {
      isDestroyed: () => boolean
      isVisible: () => boolean
      isMinimized: () => boolean
    }
  >()
}))

vi.mock('electron', () => ({
  BrowserWindow: {
    fromWebContents: vi.fn((contents: unknown) =>
      typeof contents === 'object' && contents !== null
        ? (ipcState.windowsByContents.get(contents) ?? null)
        : null
    )
  },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => {
      ipcState.handlers.set(channel, handler)
    }),
    removeHandler: vi.fn((channel: string) => {
      ipcState.handlers.delete(channel)
    }),
    on: vi.fn((channel: string, listener: (event: unknown, ...args: unknown[]) => void) => {
      const list = ipcState.listeners.get(channel) ?? []
      list.push(listener)
      ipcState.listeners.set(channel, list)
    }),
    removeAllListeners: vi.fn((channel: string) => {
      ipcState.listeners.delete(channel)
    })
  }
}))

import { makePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import type { ResourceViewAdmission } from '../../../shared/diagnostics/resource-view-admission'
import type { PtyRendererDelivery } from '../pty/session'
import { createBackendTerminalIpcHost } from '../../backend/backend-terminal-ipc-host'
import { getPtyIpc } from '../pty/pty-host-bindings'
import {
  declarePendingPaneSerializer,
  deletePendingPtyIdIfUnowned,
  hasPendingRendererSerializerForPaneKey,
  pendingPtyIdBySerializerGeneration,
  settlePendingPaneSerializer
} from '../pty/pane/serializer-state'
import { installPtyTerminalAttentionIpcHandler } from '../pty/ipc/terminal-attention'
import { assertResourceViewVisible } from '../../window/visibility/resource-view-admission'
import { getRuntimeDesktopSurface } from '../../runtime/construction/runtime-desktop-surface'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { createBackendRuntimeForwarder } from './backend-runtime-forwarding'
import { createBackendTerminalForwarder } from './backend-terminal-forwarding'

function nodePort(port: MessageChannel['port1']): BackendPort {
  return {
    postMessage: (message) => port.postMessage(message),
    onMessage: (listener) => {
      port.on('message', listener)
      return () => port.off('message', listener)
    },
    onClose: (listener) => {
      port.on('close', listener)
      return () => port.off('close', listener)
    },
    close: () => port.close()
  }
}

class FakeWebContents extends EventEmitter {
  readonly mainFrame = { id: 'main-frame' }
  private destroyed = false

  constructor(readonly id: number) {
    super()
  }

  isDestroyed(): boolean {
    return this.destroyed
  }

  send(): void {}

  destroy(): void {
    this.destroyed = true
    this.emit('destroyed')
  }
}

function createHarness(options?: {
  mainWindowVisible?: boolean
  reclaimTerminalForDesktop?: (ptyId: string) => Promise<boolean>
}) {
  const host = createBackendTerminalIpcHost()
  const mainSender = new FakeWebContents(41)
  const secondarySender = new FakeWebContents(42)
  const mainWindow = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    isFocused: () => true,
    isVisible: () => options?.mainWindowVisible ?? true,
    isMinimized: () => false,
    webContents: mainSender
  })
  ipcState.windowsByContents.set(mainSender, mainWindow)
  ipcState.windowsByContents.set(
    secondarySender,
    Object.assign(new EventEmitter(), {
      isDestroyed: () => false,
      isVisible: () => false,
      isMinimized: () => false
    })
  )

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal stub implementing only the runtime methods exercised by Row 5 handlers.
  const runtime = {
    getAllTerminalFitOverrides: () =>
      new Map([['pty-1', { mode: 'mobile-fit' as const, cols: 80, rows: 24 }]]),
    getAllTerminalDrivers: () =>
      new Map([['pty-1', { kind: 'desktop', clientId: 'desktop-renderer', since: 1 }]]),
    reclaimTerminalForDesktop:
      options?.reclaimTerminalForDesktop ?? (async (ptyId: string) => ptyId === 'pty-1'),
    getTerminalAttention: (ptyId: string) => ({
      active: ptyId === 'pty-1',
      readers: 1
    })
  } as unknown as OrcaRuntimeService

  host.attachRuntime(runtime)

  const { port1, port2 } = new MessageChannel()
  const mainRpc = new BackendPortRpc(
    nodePort(port1),
    'desktop',
    async () => null,
    undefined,
    undefined,
    { limits: BACKEND_RUNTIME_RPC_LIMITS }
  )
  const backendRpc = new BackendPortRpc(
    nodePort(port2),
    'backend-1',
    async (method, params, signal) => {
      if (method === BACKEND_RUNTIME_TERMINAL_INVOKE_METHOD) {
        return host.invoke(BackendRuntimeTerminalInvokeParamsSchema.parse(params), signal)
      }
      if (method === BACKEND_RUNTIME_TERMINAL_NOTIFY_METHOD) {
        host.notify(BackendRuntimeTerminalNotifyParamsSchema.parse(params))
        return null
      }
      if (method === BACKEND_RUNTIME_CLEANUP_CONNECTION_METHOD) {
        const { senderId } = BackendRuntimeCleanupConnectionParamsSchema.parse(params)
        if (senderId !== undefined) {
          host.cleanupSender(senderId)
        }
        return null
      }
      throw new Error(`Unexpected method: ${method}`)
    },
    undefined,
    undefined,
    { limits: BACKEND_RUNTIME_RPC_LIMITS }
  )

  const runtimeForwarder = createBackendRuntimeForwarder({
    callRuntimeControl: (method, params, signal, callOpts) =>
      mainRpc.call(method, params, signal, callOpts)
  })
  const terminalForwarder = createBackendTerminalForwarder(
    {
      callRuntimeControl: (method, params, signal, callOpts) =>
        mainRpc.call(method, params, signal, callOpts)
    },
    {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Test double implements the PtyRendererDelivery subset checked by isMainWindowPtyIpcEvent.
      getMainWindow: () => mainWindow as unknown as PtyRendererDelivery,
      trackSender: (sender) => runtimeForwarder.trackSender(sender)
    }
  )
  runtimeForwarder.register()
  terminalForwarder.register()

  return {
    host,
    runtime,
    mainSender,
    secondarySender,
    mainWindow,
    terminalForwarder,
    mainRpc,
    backendRpc,
    port1,
    port2,
    cleanup: () => {
      terminalForwarder.dispose()
      runtimeForwarder.dispose()
      host.dispose()
      mainRpc.close()
      backendRpc.close()
    }
  }
}

describe('backend terminal forwarding (Row 5)', () => {
  const cleanups: (() => void)[] = []

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.()
    }
    ipcState.handlers.clear()
    ipcState.listeners.clear()
  })

  it('registers all 28 Row 5 channels and routes runtime terminal fit/driver and PTY handlers to the backend', async () => {
    const h = createHarness()
    cleanups.push(h.cleanup)

    for (const channel of BACKEND_TERMINAL_INVOKE_CHANNELS) {
      expect(ipcState.handlers.has(channel)).toBe(true)
    }
    for (const channel of BACKEND_TERMINAL_NOTIFY_CHANNELS) {
      expect(ipcState.listeners.has(channel)).toBe(true)
    }

    const backendIpc = getPtyIpc()
    backendIpc.handle('pty:spawn', (_event, opts: { cwd?: string }) => ({
      id: 'pty-spawned-1',
      cwd: opts?.cwd
    }))
    backendIpc.handle('pty:attachPane', (_event, req: { leafId: string }) => ({
      state: 'attached',
      terminal: { id: `pty-for-${req.leafId}` }
    }))
    const viewAttributes: unknown[] = []
    backendIpc.on('pty:terminalViewAttributes', (_event, attrs: unknown) => {
      viewAttributes.push(attrs)
    })

    const event = { sender: h.mainSender, senderFrame: h.mainSender.mainFrame }
    await expect(ipcState.handlers.get('pty:spawn')!(event, { cwd: '/tmp/work' })).resolves.toEqual(
      { id: 'pty-spawned-1', cwd: '/tmp/work' }
    )
    await expect(
      ipcState.handlers.get('pty:attachPane')!(event, { leafId: 'leaf-1' })
    ).resolves.toEqual({ state: 'attached', terminal: { id: 'pty-for-leaf-1' } })

    await expect(ipcState.handlers.get('runtime:getTerminalFitOverrides')!(event)).resolves.toEqual(
      [{ ptyId: 'pty-1', mode: 'mobile-fit', cols: 80, rows: 24 }]
    )
    await expect(ipcState.handlers.get('runtime:getTerminalDrivers')!(event)).resolves.toEqual([
      { ptyId: 'pty-1', driver: { kind: 'desktop', clientId: 'desktop-renderer', since: 1 } }
    ])
    await expect(
      ipcState.handlers.get('runtime:restoreTerminalFit')!(event, { ptyId: 'pty-1' })
    ).resolves.toEqual({ restored: true })

    ipcState.listeners.get('pty:terminalViewAttributes')![0](event, { bg: '#000000' })
    await vi.waitFor(() => {
      expect(viewAttributes).toEqual([{ bg: '#000000' }])
    })
  })

  it('enforces main-frame, main-window attention, and resource-view visibility security boundaries', async () => {
    const h = createHarness()
    cleanups.push(h.cleanup)

    installPtyTerminalAttentionIpcHandler({ runtime: h.runtime })
    const backendIpc = getPtyIpc()
    backendIpc.handle('pty:listSessions', (event, _scope, admission: unknown) => {
      const parsedAdmission: ResourceViewAdmission | undefined =
        typeof admission === 'object' &&
        admission !== null &&
        'resourceManagerView' in admission &&
        admission.resourceManagerView === true
          ? { resourceManagerView: true }
          : undefined
      assertResourceViewVisible(event, parsedAdmission)
      return [{ id: 'pty-1', cwd: '/tmp', title: 'bash' }]
    })

    const mainEvent = { sender: h.mainSender, senderFrame: h.mainSender.mainFrame }
    const subframeEvent = { sender: h.mainSender, senderFrame: { id: 'subframe' } }
    const secondaryEvent = { sender: h.secondarySender, senderFrame: h.secondarySender.mainFrame }

    // Non-main-frame rejected before forwarding.
    await expect(
      ipcState.handlers.get('pty:hasPty')!(subframeEvent, { id: 'pty-1' })
    ).rejects.toThrow('current main frame')

    // pty:getTerminalAttention enforces main-window sender in main and passes trusted flag to backend.
    await expect(
      ipcState.handlers.get('pty:getTerminalAttention')!(secondaryEvent, ['pty-1'])
    ).resolves.toEqual({})
    await expect(
      ipcState.handlers.get('pty:getTerminalAttention')!(mainEvent, ['pty-1'])
    ).resolves.toEqual({ 'pty-1': { active: true, readers: 1 } })

    // pty:listSessions enforces resource-view visibility in main and admits visible windows in backend.
    await expect(
      ipcState.handlers.get('pty:listSessions')!(secondaryEvent, undefined, {
        resourceManagerView: true
      })
    ).rejects.toThrow('view_not_visible')
    await expect(
      ipcState.handlers.get('pty:listSessions')!(mainEvent, undefined, {
        resourceManagerView: true
      })
    ).resolves.toEqual([{ id: 'pty-1', cwd: '/tmp', title: 'bash' }])
  })

  it('settles in-flight pty:spawn once without replay when the backend dies mid-operation', async () => {
    const h = createHarness()
    cleanups.push(h.cleanup)

    let spawnCalls = 0
    const backendIpc = getPtyIpc()
    backendIpc.handle('pty:spawn', async () => {
      spawnCalls += 1
      await new Promise(() => {})
    })

    const event = { sender: h.mainSender, senderFrame: h.mainSender.mainFrame }
    const pendingSpawn = ipcState.handlers.get('pty:spawn')!(event, { cwd: '/tmp' })

    await vi.waitFor(() => {
      expect(spawnCalls).toBe(1)
    })

    // Simulate backend crash (SIGKILL drops its MessagePort).
    h.port2.close()

    await expect(pendingSpawn).rejects.toThrow()
    expect(spawnCalls).toBe(1)
  })

  it('aborts in-flight pty:inspectProcess and cleans up pending pane serializers when the renderer goes away', async () => {
    const h = createHarness()
    cleanups.push(h.cleanup)

    const backendIpc = getPtyIpc()
    const cancelledChecks: string[] = []
    let inspectStarted = false
    backendIpc.on('pty:cancelRunningWorkCheck', (_event, checkId: unknown) => {
      if (typeof checkId === 'string') {
        cancelledChecks.push(checkId)
      }
    })
    backendIpc.handle('pty:inspectProcess', async () => {
      inspectStarted = true
      await new Promise(() => {})
    })
    backendIpc.handle('pty:declarePendingPaneSerializer', (event, args: { paneKey: string }) =>
      declarePendingPaneSerializer(args.paneKey, event.sender)
    )
    backendIpc.handle(
      'pty:settlePaneSerializer',
      (_event, args: { paneKey: string; gen: number }) => {
        settlePendingPaneSerializer(args.paneKey, args.gen)
      }
    )

    const event = { sender: h.mainSender, senderFrame: h.mainSender.mainFrame }
    const paneKey = makePaneKey('tab-1', '11111111-1111-4111-8111-111111111111')
    const gen = await ipcState.handlers.get('pty:declarePendingPaneSerializer')!(event, { paneKey })
    expect(typeof gen).toBe('number')
    expect(hasPendingRendererSerializerForPaneKey(paneKey)).toBe(true)

    const pendingInspect = ipcState.handlers.get('pty:inspectProcess')!(event, {
      id: 'pty-1',
      runningWorkSinceMs: 1000,
      runningWorkCheckId: 'check-42'
    })
    await vi.waitFor(() => {
      expect(inspectStarted).toBe(true)
    })

    // Renderer closes/crashes without settling its serializer or cancelling its work check.
    h.mainSender.destroy()

    await expect(pendingInspect).rejects.toThrow()
    await vi.waitFor(() => {
      expect(cancelledChecks).toEqual(['check-42'])
      expect(hasPendingRendererSerializerForPaneKey(paneKey)).toBe(false)
      expect(h.host.syntheticSenderCount()).toBe(0)
    })
  })

  it('revokes resource-view admission immediately when the window hides mid-listing', async () => {
    const h = createHarness()
    cleanups.push(h.cleanup)

    let resumeListing!: () => void
    let secondCheckFailed = false
    const backendIpc = getPtyIpc()
    backendIpc.handle('pty:listSessions', async (event, _scope, admission: unknown) => {
      const parsedAdmission: ResourceViewAdmission | undefined =
        typeof admission === 'object' &&
        admission !== null &&
        'resourceManagerView' in admission &&
        admission.resourceManagerView === true
          ? { resourceManagerView: true }
          : undefined
      assertResourceViewVisible(event, parsedAdmission)
      await new Promise<void>((resolve) => {
        resumeListing = resolve
      })
      try {
        assertResourceViewVisible(event, parsedAdmission)
      } catch (error) {
        if (error instanceof Error && error.message === 'view_not_visible') {
          secondCheckFailed = true
        }
        throw error
      }
      return [{ id: 'pty-1', cwd: '/tmp', title: 'bash' }]
    })

    const event = { sender: h.mainSender, senderFrame: h.mainSender.mainFrame }
    const pendingList = ipcState.handlers.get('pty:listSessions')!(event, undefined, {
      resourceManagerView: true
    })

    await vi.waitFor(() => {
      expect(typeof resumeListing).toBe('function')
    })

    // Window hides while listing is waiting on provider startup.
    h.mainWindow.emit('hide')
    await expect(pendingList).rejects.toThrow('view_not_visible')
    await vi.waitFor(() => {
      expect(getRuntimeDesktopSurface().isResourceViewVisible?.(h.mainSender.id)).toBe(false)
    })
    resumeListing()

    await vi.waitFor(() => {
      expect(secondCheckFailed).toBe(true)
    })
  })

  it('preserves another pane serializer binding when a stale settle arrives for a reused generation', async () => {
    const h = createHarness()
    cleanups.push(h.cleanup)

    const paneA = makePaneKey('tab-a', '11111111-1111-4111-8111-111111111111')
    const paneB = makePaneKey('tab-b', '22222222-2222-4222-8222-222222222222')
    const backendIpc = getPtyIpc()
    backendIpc.handle('pty:declarePendingPaneSerializer', (event, args: { paneKey: string }) =>
      declarePendingPaneSerializer(args.paneKey, event.sender)
    )
    backendIpc.handle(
      'pty:settlePaneSerializer',
      (_event, args: { paneKey: string; gen: number }) => {
        settlePendingPaneSerializer(args.paneKey, args.gen)
        deletePendingPtyIdIfUnowned(args.gen)
      }
    )

    const event = { sender: h.mainSender, senderFrame: h.mainSender.mainFrame }
    const gen = await ipcState.handlers.get('pty:declarePendingPaneSerializer')!(event, {
      paneKey: paneB
    })
    if (typeof gen !== 'number') {
      throw new Error('Expected numeric serializer generation')
    }
    pendingPtyIdBySerializerGeneration.set(gen, 'pty-b')

    // Stale settle for paneA with the same generation number must not delete paneB's binding.
    await ipcState.handlers.get('pty:settlePaneSerializer')!(event, { paneKey: paneA, gen })
    expect(pendingPtyIdBySerializerGeneration.get(gen)).toBe('pty-b')

    // Settling the owning paneB removes the binding cleanly.
    await ipcState.handlers.get('pty:settlePaneSerializer')!(event, { paneKey: paneB, gen })
    expect(pendingPtyIdBySerializerGeneration.has(gen)).toBe(false)
  })

  it('cancels active work on dispose and skips handlers for pre-aborted signals', async () => {
    const h = createHarness()
    cleanups.push(h.cleanup)

    const backendIpc = getPtyIpc()
    let preAbortedCalled = false
    backendIpc.handle('pty:hasPty', () => {
      preAbortedCalled = true
      return true
    })
    const preAborted = new AbortController()
    preAborted.abort(new Error('already_aborted'))
    await expect(
      h.host.invoke(
        { channel: 'pty:hasPty', args: [{ id: 'pty-1' }], senderId: 41 },
        preAborted.signal
      )
    ).rejects.toThrow('already_aborted')
    expect(preAbortedCalled).toBe(false)

    const cancelledChecks: string[] = []
    let inspectStarted = false
    backendIpc.on('pty:cancelRunningWorkCheck', (_event, checkId: unknown) => {
      if (typeof checkId === 'string') {
        cancelledChecks.push(checkId)
      }
    })
    backendIpc.handle('pty:inspectProcess', async () => {
      inspectStarted = true
      await new Promise(() => {})
    })

    const event = { sender: h.mainSender, senderFrame: h.mainSender.mainFrame }
    const pendingInspect = ipcState.handlers.get('pty:inspectProcess')!(event, {
      id: 'pty-1',
      runningWorkSinceMs: 1000,
      runningWorkCheckId: 'check-dispose'
    })
    await vi.waitFor(() => {
      expect(inspectStarted).toBe(true)
    })

    h.terminalForwarder.dispose()
    await expect(pendingInspect).rejects.toThrow()
    await vi.waitFor(() => {
      expect(cancelledChecks).toEqual(['check-dispose'])
    })
  })
})
