import { MessageChannel } from 'node:worker_threads'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { BackendPortRpc, type BackendPort } from '#shared/backend/backend-port-rpc'
import {
  BACKEND_RUNTIME_CORE_IPC_HOST_METHOD,
  BACKEND_RUNTIME_RPC_LIMITS,
  BackendRuntimeCoreIpcHostParamsSchema
} from '#shared/backend/backend-runtime-contract'
import { conversationReferenceUri } from '#shared/conversation-reference'
import { handleDesktopHostAction } from '../ipc/runtime-client/backend-desktop-host-actions'
import {
  getRuntimeDesktopSurface,
  setRuntimeDesktopSurface
} from '../runtime/construction/runtime-desktop-surface'
import { createBackendTerminalIpcHost } from './backend-terminal-ipc-host'

const mocks = vi.hoisted(() => ({
  callRuntimeEnvironment: vi.fn(),
  findRelayableEnvironment: vi.fn()
}))

vi.mock('electron', () => ({
  app: {
    getPath: () => tmpdir(),
    getAppPath: () => tmpdir(),
    isPackaged: false,
    on: vi.fn(),
    off: vi.fn()
  },
  BrowserWindow: { getAllWindows: () => [] },
  powerMonitor: { on: vi.fn(), off: vi.fn() },
  shell: { openExternal: vi.fn(), trashItem: vi.fn() },
  webContents: { fromId: () => null }
}))

vi.mock('../runtime/environments/requests/runtime-environment-transport-routing', () => ({
  callRuntimeEnvironment: mocks.callRuntimeEnvironment
}))

vi.mock('../runtime/environments/mobile-relay/relayable-runtime-environments', () => ({
  findRelayableEnvironment: mocks.findRelayableEnvironment
}))

const nodePort = (port: MessageChannel['port1']): BackendPort => ({
  postMessage: (message) => port.postMessage(message),
  onMessage: (listener) => (port.on('message', listener), () => port.off('message', listener)),
  onClose: (listener) => (port.on('close', listener), () => port.off('close', listener)),
  close: () => port.close()
})

const reference = conversationReferenceUri(
  '12345678-1234-4234-8234-123456789abc',
  'runtime:paired-server'
)
const createRequest = {
  source: { kind: 'structured' as const, sessionId: 'source', workspaceId: 'workspace' },
  executionHostId: 'runtime:paired-server' as const,
  title: 'Source'
}

describe('backend conversation reference bridge', () => {
  const originalSurface = getRuntimeDesktopSurface()
  let cleanup: (() => void) | undefined

  beforeEach(() => {
    mocks.callRuntimeEnvironment.mockReset()
    mocks.findRelayableEnvironment.mockReset()
    installFakeAppEnvironment({ getPath: () => tmpdir() })
  })

  afterEach(() => {
    cleanup?.()
    cleanup = undefined
    setRuntimeDesktopSurface(originalSurface)
  })

  function mountBridge() {
    const channel = new MessageChannel()
    const backendAbort = new AbortController()
    const mainRpc = new BackendPortRpc(
      nodePort(channel.port1),
      'desktop',
      async (method, rawParams, signal) => {
        if (method !== BACKEND_RUNTIME_CORE_IPC_HOST_METHOD) {
          throw new Error(`Unexpected method: ${method}`)
        }
        const parsed = BackendRuntimeCoreIpcHostParamsSchema.parse(rawParams)
        if (parsed.op === 'send' || parsed.op === 'plugin') {
          throw new Error(`Unexpected ${parsed.op} op`)
        }
        return handleDesktopHostAction(parsed, undefined, signal)
      },
      undefined,
      undefined,
      { limits: BACKEND_RUNTIME_RPC_LIMITS }
    )
    const backendRpc = new BackendPortRpc(
      nodePort(channel.port2),
      'backend',
      async (method) => {
        throw new Error(`Unexpected backend method: ${method}`)
      },
      undefined,
      undefined,
      { limits: BACKEND_RUNTIME_RPC_LIMITS }
    )
    const host = createBackendTerminalIpcHost(undefined, (params, signal) =>
      backendRpc.call(
        BACKEND_RUNTIME_CORE_IPC_HOST_METHOD,
        params,
        signal ? AbortSignal.any([signal, backendAbort.signal]) : backendAbort.signal
      )
    )
    cleanup = () => {
      backendAbort.abort()
      host.dispose()
      backendRpc.close()
      mainRpc.close()
      channel.port1.close()
      channel.port2.close()
    }
    return getRuntimeDesktopSurface()
  }

  it('rejects paired ownWslHostsOnly reads and creates targeting a non-WSL server before contacting it', async () => {
    const surface = mountBridge()
    // Non-WSL paired server: relayable returns reach: null.
    mocks.findRelayableEnvironment.mockResolvedValue({
      environment: { id: 'paired-server', pairingRevision: 1 },
      reach: null
    })

    await expect(
      surface.forwardConversationReference!(
        'conversation.read',
        { reference },
        { ownWslHostsOnly: true }
      )
    ).rejects.toThrow('not available on this host')
    await expect(
      surface.forwardConversationReferenceCreate!(createRequest, { ownWslHostsOnly: true })
    ).rejects.toThrow('not available on this host')

    expect(mocks.callRuntimeEnvironment).not.toHaveBeenCalled()
  })

  it('aborts the onward runtime request when the caller cancels across the backend bridge', async () => {
    const surface = mountBridge()
    const observedSignals: AbortSignal[] = []
    let releaseRead: (() => void) | undefined
    mocks.callRuntimeEnvironment.mockImplementation(
      (
        _userDataPath: string,
        _envId: string,
        _method: string,
        _params: unknown,
        _timeoutMs: number,
        _pairingRev: number | undefined,
        _extra: unknown,
        options?: { signal?: AbortSignal }
      ) =>
        new Promise((_resolve, reject) => {
          const onwardSignal = options?.signal
          if (onwardSignal) {
            observedSignals.push(onwardSignal)
            onwardSignal.addEventListener('abort', () => reject(new Error('onward aborted')), {
              once: true
            })
          }
          releaseRead?.()
        })
    )

    const readStarted = new Promise<void>((resolve) => {
      releaseRead = resolve
    })
    const readController = new AbortController()
    const pendingRead = surface.forwardConversationReference!(
      'conversation.read',
      { reference },
      { signal: readController.signal }
    )
    await readStarted
    expect(observedSignals).toHaveLength(1)
    expect(observedSignals[0]!.aborted).toBe(false)
    readController.abort()
    await expect(pendingRead).rejects.toThrow()
    await vi.waitFor(() => {
      expect(observedSignals[0]!.aborted).toBe(true)
    })

    const createStarted = new Promise<void>((resolve) => {
      releaseRead = resolve
    })
    const createController = new AbortController()
    const pendingCreate = surface.forwardConversationReferenceCreate!(createRequest, {
      signal: createController.signal
    })
    await createStarted
    expect(observedSignals).toHaveLength(2)
    expect(observedSignals[1]!.aborted).toBe(false)
    createController.abort()
    await expect(pendingCreate).rejects.toThrow()
    await vi.waitFor(() => {
      expect(observedSignals[1]!.aborted).toBe(true)
    })
  })
})
