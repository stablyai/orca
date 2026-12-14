// An explorer drop is a person's act, but no user activation in Chromium: its import says so
// itself, so its first call may wake a host stopped idle and waits through that wake. A host still
// starting past that wait fails the drop in words; the failure is never dropped.
import { beforeEach, expect, it, vi } from 'vitest'
import { RuntimeRpcCallError } from '../../rpc/calls/runtime-rpc-result'

const { sent, stillStarting } = vi.hoisted(() => ({
  sent: new Array<{ method: string; wake?: boolean }>(),
  stillStarting: { value: false }
}))
vi.mock('../../rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (
    _target: unknown,
    method: string,
    _params: unknown,
    options: { wake?: boolean }
  ) => {
    sent.push({ method, ...(options?.wake !== undefined ? { wake: options.wake } : {}) })
    if (method === 'status.get' && stillStarting.value) {
      throw new RuntimeRpcCallError({
        id: 'status.get',
        ok: false,
        error: {
          code: 'relayed_wsl_host_still_starting',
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

const context = {
  target: { kind: 'environment' as const, environmentId: 'relayed-wsl:windows:wsl%3AUbuntu' },
  worktreeId: 'wt',
  worktreePath: '/home/me/repo'
}
const drop = (options?: { wake?: true }) =>
  importExternalPathsToRuntime(context, ['/local/a.txt'], '/home/me/repo', options)

beforeEach(() => {
  sent.length = 0
  stillStarting.value = false
  vi.stubGlobal('window', {
    api: {
      fs: {
        uploadExternalFileToRuntime: async () => {},
        stageExternalPathsForRuntimeUpload: async () => ({ sources: [] })
      }
    }
  })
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
