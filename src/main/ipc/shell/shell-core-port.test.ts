import type * as NodePath from 'node:path'
import { MessageChannel } from 'node:worker_threads'
import type { IpcMainInvokeEvent } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BACKEND_RUNTIME_CONTROL_INVOKE_METHOD,
  BackendRuntimeControlInvokeParamsSchema
} from '../../../shared/backend/backend-control-lane'
import {
  BackendPortRpc,
  type BackendPort,
  type BackendPortRpcCallOptions
} from '../../../shared/backend/backend-port-rpc'
import { BACKEND_RUNTIME_RPC_LIMITS } from '../../../shared/backend/backend-runtime-contract'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import { createBackendCoreIpcHost } from '../../backend/backend-core-ipc-host'
import { registerBackendDesktopCoreCalls } from '../../backend/backend-desktop-core-ipc-registration'
import { resolveLocalFileRequestPath } from '../../filesystem/access/local-file-access-resolution'
import {
  approveUncHostForSession,
  clearApprovedUncHostsForTest,
  isApprovedUncHost
} from '../../filesystem/access/unc-host-approval'
import { Store } from '../../persistence/loading-store/store'
import type { IpcHandleListener, IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { createBackendDesktopCoreCalls } from '../runtime-client/backend-core-calls'
import { registerShellHandlers } from './shell'
import type { ShellCorePort } from './shell-core-port'

// Use Windows path flavor on every host so UNC network share gates run deterministically.
vi.mock('node:path', async () => {
  const actual = await vi.importActual<typeof NodePath>('node:path')
  return { ...actual.win32, default: actual.win32 }
})

const mocks = vi.hoisted(() => ({
  showMessageBox: vi.fn<() => Promise<{ response: number }>>(),
  statWithoutArchiveLock: vi.fn<() => Promise<object>>()
}))

vi.mock('electron', () => ({
  app: { getPath: () => 'C:\\Users\\me\\AppData\\Roaming\\Orca' },
  BrowserWindow: { fromWebContents: () => null },
  dialog: { showMessageBox: mocks.showMessageBox },
  ipcMain: { handle: vi.fn(), on: vi.fn(), removeHandler: vi.fn() },
  shell: { showItemInFolder: vi.fn(), openExternal: vi.fn() }
}))

vi.mock('../../filesystem/asar-transparent-fs', () => ({
  statWithoutArchiveLock: mocks.statWithoutArchiveLock
}))

const nodePort = (port: MessageChannel['port1']): BackendPort => ({
  postMessage: (message) => port.postMessage(message),
  onMessage: (listener) => (port.on('message', listener), () => port.off('message', listener)),
  onClose: (listener) => (port.on('close', listener), () => port.off('close', listener)),
  close: () => port.close()
})

const realPlatform = process.platform
const cleanups: (() => void)[] = []

function setupBridge(store: Store, options: { connected?: boolean } = {}) {
  const { port1, port2 } = new MessageChannel()
  const host = createBackendCoreIpcHost()
  const disposeCalls = registerBackendDesktopCoreCalls({
    registrar: host.registrar,
    store,
    runtime: { ensureStructuredAgentSessionHost: async () => undefined }
  })
  const server = new BackendPortRpc(
    nodePort(port2),
    'backend',
    async (method, params, signal) => {
      if (method === BACKEND_RUNTIME_CONTROL_INVOKE_METHOD) {
        return host.invoke(BackendRuntimeControlInvokeParamsSchema.parse(params), signal)
      }
      throw new Error(`Unexpected method: ${method}`)
    },
    undefined,
    undefined,
    { limits: BACKEND_RUNTIME_RPC_LIMITS }
  )
  const client = new BackendPortRpc(
    nodePort(port1),
    'desktop',
    async () => null,
    undefined,
    undefined,
    { limits: BACKEND_RUNTIME_RPC_LIMITS }
  )
  const backend =
    options.connected === false
      ? null
      : {
          callRuntimeControl: (
            method: string,
            params: unknown,
            signal?: AbortSignal,
            callOptions?: BackendPortRpcCallOptions
          ) => client.call(method, params, signal, callOptions)
        }
  const coreCalls = createBackendDesktopCoreCalls(backend)
  const handlers = new Map<string, IpcHandleListener>()
  const registrar: IpcHandleRegistrar = {
    handle: (channel, listener) => {
      handlers.set(channel, listener)
    }
  }
  const core: ShellCorePort = {
    getOpenInApplications: () => undefined,
    getAllowedUncHosts: () => undefined,
    getAllowedRoots: () => coreCalls.getAllowedRoots(),
    getSshTarget: async (connectionId) => (await coreCalls.getSshTarget(connectionId)) ?? undefined,
    approveUncHost: async (hostKey, persist) => {
      try {
        const { approved } = await coreCalls.approveUncHost(hostKey, persist)
        if (!approved) {
          return false
        }
        approveUncHostForSession(hostKey)
        return true
      } catch {
        return false
      }
    }
  }
  registerShellHandlers(core, async () => [], registrar)
  cleanups.push(() => {
    disposeCalls()
    host.dispose()
    client.close()
    server.close()
    port1.close()
    port2.close()
  })
  const invoke = (channel: string, ...args: unknown[]): unknown => {
    const listener = handlers.get(channel)
    if (!listener) {
      throw new Error(`Missing handler for ${channel}`)
    }
    const invokeEvent: Pick<IpcMainInvokeEvent, 'sender'> = {
      sender: Object.create(null)
    }
    // Reflect.apply passes the minimal sender stub without a type assertion.
    return Reflect.apply(listener, undefined, [invokeEvent, ...args])
  }
  return { coreCalls, invoke }
}

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  clearApprovedUncHostsForTest()
  mocks.statWithoutArchiveLock.mockResolvedValue({ isFile: () => true, isDirectory: () => false })
})

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.()
  }
  clearApprovedUncHostsForTest()
  Object.defineProperty(process, 'platform', { value: realPlatform })
  vi.clearAllMocks()
})

describe('shell backend core port', () => {
  it('propagates Always allow UNC host approval to both main and backend and persists it', async () => {
    const store = new Store({ serializedState: '{}' })
    const { invoke } = setupBridge(store)
    const shareFile = '\\\\fileserver.corp\\share\\notes.md'

    await expect(invoke('shell:pathExists', shareFile)).resolves.toBe(false)
    expect(mocks.statWithoutArchiveLock).not.toHaveBeenCalled()

    mocks.showMessageBox.mockResolvedValueOnce({ response: 1 })
    await expect(invoke('shell:confirmUncHostAccess', 'fileserver.corp')).resolves.toBe(
      'always-allow'
    )
    expect(store.getSettings().allowedUncHosts).toEqual(['fileserver.corp'])

    // Simulate a fresh process with empty session memory: persisted approval must still work in both.
    clearApprovedUncHostsForTest()
    await expect(invoke('shell:pathExists', shareFile)).resolves.toBe(true)
    await expect(
      resolveLocalFileRequestPath(shareFile, { kind: 'user-file' }, store)
    ).resolves.toContain('fileserver.corp')
  })

  it('approves allow-once for the session without persisting allowedUncHosts', async () => {
    const store = new Store({ serializedState: '{}' })
    const { invoke } = setupBridge(store)

    mocks.showMessageBox.mockResolvedValueOnce({ response: 0 })
    await expect(invoke('shell:confirmUncHostAccess', 'fileserver.corp')).resolves.toBe(
      'allow-once'
    )
    expect(isApprovedUncHost('fileserver.corp')).toBe(true)
    expect(store.getSettings().allowedUncHosts).toBeUndefined()
  })

  it('fails closed on UNC approval and checks when the backend is lost', async () => {
    const store = new Store({ serializedState: '{}' })
    const { invoke } = setupBridge(store, { connected: false })

    mocks.showMessageBox.mockResolvedValueOnce({ response: 1 })
    await expect(invoke('shell:confirmUncHostAccess', 'fileserver.corp')).resolves.toBe('cancel')
    expect(isApprovedUncHost('fileserver.corp')).toBe(false)
    expect(store.getSettings().allowedUncHosts).toBeUndefined()

    await expect(invoke('shell:pathExists', '\\\\fileserver.corp\\share\\a.md')).resolves.toBe(
      false
    )
    expect(mocks.statWithoutArchiveLock).not.toHaveBeenCalled()
  })

  it('returns backend SSH targets over desktop:core and null when missing', async () => {
    const sshTarget: SshTarget = {
      id: 'ssh-1',
      label: 'Dev Box',
      host: 'dev.internal',
      port: 22,
      username: 'alice',
      configHost: 'dev-box'
    }
    const store = new Store({ serializedState: JSON.stringify({ sshTargets: [sshTarget] }) })
    const { coreCalls } = setupBridge(store)

    await expect(coreCalls.getSshTarget('ssh-1')).resolves.toEqual({ ...sshTarget, generation: 1 })
    await expect(coreCalls.getSshTarget('missing')).resolves.toBeNull()
  })
})
