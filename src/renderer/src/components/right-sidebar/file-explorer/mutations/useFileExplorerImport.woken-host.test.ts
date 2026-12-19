// @vitest-environment happy-dom
// A drop onto an explorer folder of a WSL host stopped idle: the import's probe wakes the host,
// whose first answer the window records as a new connection. Both fences the drop runs under, the
// import's session and the explorer's own operation guard, hold to that connection when it is
// the runtime the probe proved, so the file lands; a host back as another runtime still ends it.
import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PreparedDroppedPaths } from '../../../../../../shared/file-import/native-file-drop-preparation'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'

const ENV = 'relayed-wsl:windows:wsl%3AUbuntu'
const WORKTREE = 'repo-1::/home/me/repo'

type CapturedDropOwner = {
  captureDestination: (event: DragEvent) => unknown
  onDrop: (prepared: PreparedDroppedPaths, context: { destination?: unknown }) => Promise<void>
}

const { dropOwner, sent, onProbe, toastError } = vi.hoisted(() => {
  const dropOwner: { current: CapturedDropOwner | null } = { current: null }
  return {
    dropOwner,
    sent: new Array<string>(),
    onProbe: { current: (): void => {} },
    toastError: vi.fn()
  }
})

vi.mock('@/lib/files/drop/use-os-file-drop-owner', () => ({
  createOsFileDropSequence: () => ({ deliveryTail: Promise.resolve() }),
  useOsFileDropOwner: (_ref: unknown, options: CapturedDropOwner) => {
    dropOwner.current = options
    return () => {}
  }
}))
vi.mock('sonner', () => ({ toast: { error: toastError } }))
// The workspace is this relayed host's: its owner resolves to it, as the explorer's does.
vi.mock('@/lib/workspace/ownership/resolve-owner', async (actual) => ({
  ...(await actual<object>()),
  resolveOwner: () => ({
    kind: 'resolved',
    owner: { endpoint: { kind: 'environment', environmentId: ENV }, at: 'local' }
  })
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (_target: unknown, method: string) => {
    sent.push(method)
    if (method === 'status.get') {
      onProbe.current()
      return { runtimeId: 'runtime-1', capabilities: [] }
    }
    return {}
  }
}))
vi.mock('../../../../../../shared/file-write/file-mutation-ownership', () => ({
  assertFileMutationOwnershipCapability: () => {}
}))
vi.mock('@/runtime/files/metadata/runtime-file-metadata-client', () => ({
  runtimePathExists: async () => false
}))

const { useFileExplorerImport } = await import('./useFileExplorerImport')
const { useAppStore } = await import('@/store/index')
const { createCompatibleRuntimeStatusResponse } =
  await import('@/runtime/rpc/testing/runtime-compatibility-test-fixture')

// The window records the woken host's answer where it had none: a new connection, on this runtime.
const recordWokenHost = (runtimeId: string) => (): void => {
  useAppStore.getState().setRuntimeEnvironmentStatus(ENV, {
    status: createCompatibleRuntimeStatusResponse(runtimeId).result,
    checkedAt: 2
  })
}

async function dropOneFile(): Promise<void> {
  renderHook(() =>
    useFileExplorerImport({
      worktreeId: WORKTREE,
      worktreePath: '/home/me/repo',
      refreshDir: async () => {},
      clearNativeDragState: () => {},
      setSelectedPath: () => {},
      operationOwner: {
        kind: 'runtime',
        environmentId: ENV,
        executionHostId: toRuntimeExecutionHostId(ENV)
      }
    })
  )
  const owner = dropOwner.current
  if (!owner) {
    throw new Error('drop owner was not registered')
  }
  const destination = owner.captureDestination(new DragEvent('drop'))
  await owner.onDrop({ paths: ['/local/a.txt'], failures: [] }, { destination })
}

beforeEach(() => {
  // Listed idle: its status was cleared.
  useAppStore.setState({
    runtimeStatusByEnvironmentId: new Map([[ENV, { status: null, checkedAt: 1 }]])
  })
  vi.stubGlobal('window', {
    ...window,
    api: {
      fs: {
        uploadExternalFileToRuntime: async () => {},
        stageExternalPathsForRuntimeUpload: async () => ({
          sources: [
            {
              status: 'staged',
              kind: 'file',
              name: 'a.txt',
              sourcePath: '/local/a.txt',
              entries: [
                {
                  kind: 'file',
                  relativePath: '',
                  byteLength: 1,
                  inode: 1,
                  deviceId: 1,
                  modifiedAtMs: 1
                }
              ]
            }
          ]
        })
      }
    }
  })
})

afterEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.unstubAllGlobals()
  dropOwner.current = null
  sent.length = 0
  onProbe.current = () => {}
  toastError.mockClear()
})

it('lands a drop on the host its own probe woke, through the explorer’s guard too', async () => {
  onProbe.current = recordWokenHost('runtime-1')
  await dropOneFile()
  expect(toastError).not.toHaveBeenCalled()
  expect(sent).toContain('files.commitUpload')
})

it('still ends a drop whose host came back as another runtime', async () => {
  onProbe.current = recordWokenHost('runtime-2')
  await dropOneFile()
  expect(toastError).toHaveBeenCalledOnce()
  expect(sent).not.toContain('files.commitUpload')
})
