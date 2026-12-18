// An explorer drop is a person's act, but no user activation in Chromium: its import says so
// itself, so its first call may wake a host stopped idle and waits through that wake. A host still
// starting past that wait fails the drop in words; the failure is never dropped.
import { beforeEach, expect, it, vi } from 'vitest'
import { RuntimeRpcCallError } from '../../rpc/calls/runtime-rpc-result'

const { sent, stillStarting, onProbe } = vi.hoisted(() => ({
  sent: new Array<{ method: string; wake?: boolean }>(),
  stillStarting: { value: false },
  // What the window records while the probe is out: a host it woke answers as a new connection.
  onProbe: { current: (): void => {} }
}))
vi.mock('../../rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (
    _target: unknown,
    method: string,
    _params: unknown,
    options: { wake?: boolean }
  ) => {
    sent.push({ method, ...(options?.wake !== undefined ? { wake: options.wake } : {}) })
    if (method === 'status.get') {
      onProbe.current()
    }
    if (method === 'status.get' && stillStarting.value) {
      throw new RuntimeRpcCallError({
        id: 'status.get',
        ok: false,
        error: {
          code: 'runtime_timeout',
          message: 'The WSL host on Windows is still starting. Try again in a moment.'
        }
      })
    }
    return method === 'status.get' ? { runtimeId: 'runtime-1', capabilities: [] } : {}
  }
}))
vi.mock('../../../../../shared/file-write/file-mutation-ownership', () => ({
  assertFileMutationOwnershipCapability: () => {}
}))
vi.mock('../metadata/runtime-file-metadata-client', () => ({
  runtimePathExists: async () => false
}))

const { importExternalPathsToRuntime } = await import('./runtime-file-import-client')
const { useAppStore } = await import('@/store/index')
const { recordRuntimeEnvironmentRuntimeId } =
  await import('@/store/slices/runtime-status/runtime-status-connection-generation')
const { createCompatibleRuntimeStatusResponse } =
  await import('../../rpc/testing/runtime-compatibility-test-fixture')

const context = {
  target: { kind: 'environment' as const, environmentId: 'relayed-wsl:windows:wsl%3AUbuntu' },
  worktreeId: 'wt',
  worktreePath: '/home/me/repo'
}
const drop = (options?: { wake?: true }) =>
  importExternalPathsToRuntime(context, ['/local/a.txt'], '/home/me/repo', options)
// The window records the woken host's answer where it had none (listed idle, its status cleared):
// the store starts a new connection for it, on this runtime.
const recordWokenHost = (runtimeId: string) => (): void => {
  useAppStore.getState().setRuntimeEnvironmentStatus(context.target.environmentId, {
    status: createCompatibleRuntimeStatusResponse(runtimeId).result,
    checkedAt: 2
  })
}

beforeEach(() => {
  sent.length = 0
  stillStarting.value = false
  onProbe.current = () => {}
  // Each case starts with the probed runtime recorded, whatever ran before: a connection change
  // must clear it for the import to end, never just find it unset.
  recordRuntimeEnvironmentRuntimeId(context.target.environmentId, 'runtime-1')
  useAppStore.setState({
    runtimeStatusByEnvironmentId: new Map([
      [context.target.environmentId, { status: null, checkedAt: 1 }]
    ])
  })
  vi.stubGlobal('window', {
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

it('keeps a drop going on the host its own probe woke, as that host answers anew', async () => {
  onProbe.current = recordWokenHost('runtime-1')
  const { results } = await drop({ wake: true })
  expect(results).toEqual([
    expect.objectContaining({ status: 'imported', destPath: '/home/me/repo/a.txt' })
  ])
  expect(sent.map(({ method }) => method)).toContain('files.commitUpload')
})

it('still ends a drop whose host’s status was cleared, naming no runtime', async () => {
  onProbe.current = () =>
    useAppStore.getState().clearRuntimeEnvironmentStatus(context.target.environmentId)
  await expect(drop({ wake: true })).rejects.toThrow(
    'Runtime connection changed; retry the import.'
  )
  expect(sent.map(({ method }) => method)).not.toContain('files.commitUpload')
})

it('still ends a drop whose host came back as another runtime', async () => {
  onProbe.current = recordWokenHost('runtime-2')
  await expect(drop({ wake: true })).rejects.toThrow(
    'Runtime connection changed; retry the import.'
  )
  expect(sent.map(({ method }) => method)).not.toContain('files.commitUpload')
})

it('lets a dropped import’s first call wake its host', async () => {
  await drop({ wake: true })
  expect(sent[0]).toEqual({ method: 'status.get', wake: true })
})

it('leaves an import nobody tagged to the recent-gesture default', async () => {
  await drop()
  expect(sent[0]).toEqual({ method: 'status.get' })
})

it('fails the drop with the host’s “still starting” words', async () => {
  stillStarting.value = true
  await expect(drop({ wake: true })).rejects.toThrow(
    'The WSL host on Windows is still starting. Try again in a moment.'
  )
})
