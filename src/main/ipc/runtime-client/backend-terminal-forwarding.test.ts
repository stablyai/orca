import { EventEmitter } from 'node:events'
import { MessageChannel } from 'node:worker_threads'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BackendPortRpc, type BackendPort } from '#shared/backend/backend-port-rpc'
import {
  BACKEND_RUNTIME_CLEANUP_CONNECTION_METHOD,
  BACKEND_RUNTIME_RPC_LIMITS,
  BACKEND_RUNTIME_TERMINAL_INVOKE_METHOD,
  BACKEND_RUNTIME_TERMINAL_NOTIFY_METHOD,
  BackendRuntimeCleanupConnectionParamsSchema,
  BackendRuntimeTerminalInvokeParamsSchema,
  BackendRuntimeTerminalNotifyParamsSchema
} from '#shared/backend/backend-runtime-contract'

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

import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { ResourceViewAdmission } from '#shared/diagnostics/resource-view-admission'
import type { PtyRendererDelivery } from '../../runtime/terminal/pty/pty-host-bindings'
import { createBackendTerminalIpcHost } from '../../backend/backend-terminal-ipc-host'
import { getPtyIpc } from '../../runtime/terminal/pty/pty-host-bindings'
import {
  declarePendingPaneSerializer,
  deletePendingPtyIdIfUnowned,
  pendingPtyIdBySerializerGeneration,
  settlePendingPaneSerializer
} from '../pty/pane/serializer-state'
import { installPtyTerminalAttentionIpcHandler } from '../pty/ipc/terminal-attention'
import { assertResourceViewVisible } from '../../window/visibility/resource-view-admission'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { BrowserWindow } from 'electron'
import { registerAppWindow } from '../../window/app-window-registry'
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
  private readonly type: string

  constructor(
    readonly id: number,
    options?: { registered?: boolean; type?: string; kind?: 'workspace' | 'dashboard' }
  ) {
    super()
    this.type = options?.type ?? 'window'
    if (options?.registered !== false) {
      const win = Object.assign(new EventEmitter(), {
        id,
        isDestroyed: () => this.destroyed,
        webContents: this
      })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Registry reads only id, isDestroyed, once, and webContents.
      registerAppWindow(win as unknown as BrowserWindow, {
        kind: options?.kind ?? 'workspace',
        restore: 'none',
        windowKey: `win-${id}-${Math.random()}`
      })
    }
  }

  getType(): string {
    return this.type
  }

  getURL(): string {
    return 'file:///app/index.html'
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
  const secondarySender = new FakeWebContents(42, { kind: 'dashboard' })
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
    parts: {
      views: {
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
      }
    }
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
    readRuntimeControl: mainRpc.call.bind(mainRpc),
    callRuntimeControl: (method, params, signal, callOpts) =>
      mainRpc.call(method, params, signal, callOpts)
  })
  const terminalForwarder = createBackendTerminalForwarder(
    {
      readRuntimeControl: mainRpc.call.bind(mainRpc),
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

    // Extension offscreen / remote senders are rejected before forwarding.
    const remoteSender = new FakeWebContents(99, { registered: false, type: 'remote' })
    const remoteEvent = { sender: remoteSender, senderFrame: remoteSender.mainFrame }
    await expect(
      ipcState.handlers.get('pty:spawn')!(remoteEvent, { id: 'pty-evil' })
    ).rejects.toThrow('trusted Orca window')
    await expect(
      ipcState.handlers.get('pty:hasPty')!(remoteEvent, { id: 'pty-1' })
    ).rejects.toThrow('trusted Orca window')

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

    await expect(pendingSpawn).rejects.toMatchObject({ code: 'backend_unavailable' })
    expect(spawnCalls).toBe(1)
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
})
