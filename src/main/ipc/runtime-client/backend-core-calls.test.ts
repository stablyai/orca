import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MessageChannel } from 'node:worker_threads'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BACKEND_RUNTIME_CONTROL_INVOKE_METHOD,
  BackendRuntimeControlInvokeParamsSchema
} from '../../../shared/backend/backend-control-lane'
import { BACKEND_DESKTOP_CORE_CHANNEL } from '../../../shared/backend/backend-desktop-core-contract'
import {
  BackendPortRpc,
  type BackendPort,
  type BackendPortRpcCallOptions
} from '../../../shared/backend/backend-port-rpc'
import {
  BACKEND_RUNTIME_CORE_IPC_HOST_METHOD,
  BACKEND_RUNTIME_RPC_LIMITS,
  BackendRuntimeCoreIpcInvokeParamsSchema
} from '../../../shared/backend/backend-runtime-contract'
import { createBackendCoreIpcHost } from '../../backend/backend-core-ipc-host'
import { registerBackendDesktopCoreCalls } from '../../backend/backend-desktop-core-calls'
import { createBackendDesktopCapabilities } from '../../backend-desktop/backend-desktop-capabilities'
import { AgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import type { Store } from '../../persistence/loading-store/store'
import type { MainOwnershipReleaseResponse } from '../../runtime/window-ownership/window-ownership-ports'
import { awaitReleaseUntilCancelled } from '../../window/ownership/ownership-release-response-parser'
import { PATH_ACCESS_DENIED_MESSAGE } from '../filesystem/access/filesystem-auth'
import { createBackendDesktopCoreCalls } from './backend-core-calls'
import { setDesktopWindowHostActionHandler } from './backend-desktop-host-actions'
import { createBackendRuntimeForwarder } from './backend-runtime-forwarding'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: {
    handle: vi.fn(),
    on: vi.fn(),
    removeHandler: vi.fn(),
    removeAllListeners: vi.fn()
  },
  shell: { trashItem: vi.fn() },
  webContents: { fromId: () => null }
}))

const nodePort = (port: MessageChannel['port1']): BackendPort => ({
  postMessage: (message) => port.postMessage(message),
  onMessage: (listener) => (port.on('message', listener), () => port.off('message', listener)),
  onClose: (listener) => (port.on('close', listener), () => port.off('close', listener)),
  close: () => port.close()
})

function createWorkspaceStore(workspaceDir: string): Store {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Authorization reads only these Store accessors.
  return {
    getSettings: () => ({ workspaceDir }),
    getRepos: () => [],
    getProjects: () => [],
    getProjectGroups: () => [],
    getFolderWorkspaces: () => [],
    getWorktreeMeta: () => undefined,
    getAllWorktreeMeta: () => ({}),
    getBots: () => [],
    getAutomationRuns: () => []
  } as unknown as Store
}

function createCoreCallsPair(store: Store) {
  const coreIpc = createBackendCoreIpcHost()
  const disposeCoreCalls = registerBackendDesktopCoreCalls({
    registrar: coreIpc.registrar,
    store,
    runtime: { ensureStructuredAgentSessionHost: async () => undefined }
  })
  const { port1, port2 } = new MessageChannel()
  let forwarderControl:
    | ((method: string, params: unknown, signal: AbortSignal) => Promise<unknown>)
    | undefined
  const mainRpc = new BackendPortRpc(
    nodePort(port1),
    'desktop',
    createBackendDesktopCapabilities(null, undefined, (method, params, signal) => {
      if (!forwarderControl) {
        throw new Error('Runtime control handler is not registered.')
      }
      return forwarderControl(method, params, signal)
    }),
    undefined,
    undefined,
    { limits: BACKEND_RUNTIME_RPC_LIMITS }
  )
  const backendRpc = new BackendPortRpc(
    nodePort(port2),
    'backend',
    async (method, params, signal) => {
      if (method === BACKEND_RUNTIME_CONTROL_INVOKE_METHOD) {
        return coreIpc.invoke(BackendRuntimeControlInvokeParamsSchema.parse(params), signal)
      }
      throw new Error(`Unexpected method: ${method}`)
    },
    undefined,
    undefined,
    { limits: BACKEND_RUNTIME_RPC_LIMITS }
  )
  const backendClient = {
    callRuntimeControl: (
      method: string,
      params: unknown,
      signal?: AbortSignal,
      options?: BackendPortRpcCallOptions
    ) => mainRpc.call(method, params, signal, options)
  }
  const forwarder = createBackendRuntimeForwarder(backendClient)
  forwarderControl = (method, params, signal) =>
    forwarder.handleRuntimeControl(method, params, signal)
  const coreCalls = createBackendDesktopCoreCalls(backendClient)
  return {
    coreCalls,
    backendRpc,
    dispose() {
      setDesktopWindowHostActionHandler(null)
      forwarder.dispose()
      backendRpc.close()
      mainRpc.close()
      disposeCoreCalls()
      coreIpc.dispose()
    }
  }
}

let tempRoot: string

beforeEach(async () => {
  tempRoot = await fs.mkdtemp(join(tmpdir(), 'orca-desktop-core-'))
})

afterEach(async () => {
  setAgentSessionAttachmentStore(null)
  setDesktopWindowHostActionHandler(null)
  await fs.rm(tempRoot, { recursive: true, force: true })
})

describe('desktop:core path authorization, attachments, and backend-death cancellation', () => {
  it('allows workspace paths, preserves exact denial text outside the workspace, blocks renderer lane, and fails closed when the backend dies', async () => {
    const workspaceDir = join(tempRoot, 'workspace')
    const outsideDir = join(tempRoot, 'outside')
    await fs.mkdir(workspaceDir, { recursive: true })
    await fs.mkdir(outsideDir, { recursive: true })
    const allowedFile = join(workspaceDir, 'note.txt')
    const outsideFile = join(outsideDir, 'secret.txt')
    await fs.writeFile(allowedFile, 'ok', 'utf8')
    await fs.writeFile(outsideFile, 'no', 'utf8')

    // Renderer-forwarded runtime-ipc.invoke must never reach main-only desktop:core.
    expect(
      BackendRuntimeCoreIpcInvokeParamsSchema.safeParse({
        channel: BACKEND_DESKTOP_CORE_CHANNEL,
        senderId: 1,
        args: [{ call: 'authorizeLocalPath', args: { path: allowedFile } }]
      }).success
    ).toBe(false)

    const pair = createCoreCallsPair(createWorkspaceStore(workspaceDir))
    try {
      const authorized = await pair.coreCalls.authorizeLocalPath(allowedFile)
      expect(authorized).toBe(await fs.realpath(allowedFile))

      await expect(pair.coreCalls.authorizeLocalPath(outsideFile)).rejects.toThrow(
        PATH_ACCESS_DENIED_MESSAGE
      )

      pair.backendRpc.close()
      await expect(pair.coreCalls.authorizeLocalPath(allowedFile)).rejects.toThrow(/disconnected/i)
    } finally {
      pair.dispose()
    }
  })

  it('stores pasted chat attachments through desktop:core and refuses when the backend is lost', async () => {
    const workspaceDir = join(tempRoot, 'workspace')
    const attachmentsDir = join(tempRoot, 'attachments')
    await fs.mkdir(workspaceDir, { recursive: true })
    setAgentSessionAttachmentStore(
      new AgentSessionAttachmentStore(attachmentsDir, { hasSession: () => true })
    )

    const pair = createCoreCallsPair(createWorkspaceStore(workspaceDir))
    try {
      const payload = Buffer.from('long pasted text payload', 'utf8')
      const savedPath = await pair.coreCalls.storeLocalChatAttachment('pasted.txt', payload)
      expect(await fs.readFile(savedPath, 'utf8')).toBe('long pasted text payload')

      pair.backendRpc.close()
      await expect(
        pair.coreCalls.storeLocalChatAttachment('pasted-after-death.txt', payload)
      ).rejects.toThrow(/disconnected/i)
    } finally {
      pair.dispose()
    }
  })

  it('aborts a waiting window release immediately when the backend dies and settles late held input', async () => {
    const workspaceDir = join(tempRoot, 'workspace')
    await fs.mkdir(workspaceDir, { recursive: true })
    const pair = createCoreCallsPair(createWorkspaceStore(workspaceDir))
    try {
      const releaseWait = Promise.withResolvers<MainOwnershipReleaseResponse | null>()
      const releaseEntered = Promise.withResolvers<void>()
      const abortedTransfers: string[] = []
      const settled = Promise.withResolvers<unknown>()

      setDesktopWindowHostActionHandler(async (action, signal) => {
        if (action.type !== 'release') {
          return null
        }
        releaseEntered.resolve()
        const result = await awaitReleaseUntilCancelled(releaseWait.promise, signal, () => {
          abortedTransfers.push(action.request.transferId)
        })
        settled.resolve(result)
        return result
      })

      const backendCall = pair.backendRpc.call(BACKEND_RUNTIME_CORE_IPC_HOST_METHOD, {
        op: 'window',
        action: {
          type: 'release',
          windowKey: 'win-2',
          request: { transferId: 'tx-1', workspaces: ['local::ws-1'] },
          timeoutMs: 60_000
        }
      })
      await releaseEntered.promise

      // Kill the backend port mid-handover: main must stop waiting at once, not after 60s.
      pair.backendRpc.close()
      await expect(backendCall).rejects.toThrow(/disconnected/i)
      expect(await settled.promise).toBeNull()
      expect(abortedTransfers).toEqual(['tx-1'])

      // A late renderer reply arriving after backend death must still settle held input as false.
      const lateAck = vi.fn()
      releaseWait.resolve({
        transferId: 'tx-1',
        heldInput: {
          'pty-1': [{ data: 'x', inputKind: 'driving', onSettled: lateAck }]
        }
      })
      await vi.waitFor(() => expect(lateAck).toHaveBeenCalledWith(false))
    } finally {
      pair.dispose()
    }
  })
})
