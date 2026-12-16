import { expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import type { IpcHandleListener, IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import type { FilesystemHandlerContext } from '../filesystem-handler-context'

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
vi.mock('../../../wsl/filesystem/wsl-unc-access-gate', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  assertWslUncPathRunning: vi.fn()
}))
vi.mock('../../preflight/preflight-wsl-refusal-retry', () => ({
  broadcastWhenRefusedWslDistroRuns: vi.fn()
}))

const { assertWslUncPathRunning, WslDistroStoppedError } =
  await import('../../../wsl/filesystem/wsl-unc-access-gate')
const { broadcastWhenRefusedWslDistroRuns } =
  await import('../../preflight/preflight-wsl-refusal-retry')
const { registerGitRemoteCompareHandlers } = await import('./compare-handlers')

it('asks to hear when a distro that refused a branch compare as stopped runs, so it re-asks', async () => {
  const handlers = new Map<string, IpcHandleListener>()
  const ipc: IpcHandleRegistrar = { handle: (channel, listener) => handlers.set(channel, listener) }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gate refuses before git:branchCompare reads the store.
  const context = { store: {} } as unknown as FilesystemHandlerContext
  registerGitRemoteCompareHandlers(context, ipc)
  const refusal = new WslDistroStoppedError('orca-qa-f4')
  vi.mocked(assertWslUncPathRunning).mockRejectedValue(refusal)

  await expect(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: git:branchCompare ignores its event.
    handlers.get('git:branchCompare')?.({} as IpcMainInvokeEvent, {
      worktreePath: '\\\\wsl.localhost\\orca-qa-f4\\home\\qa\\repo',
      baseRef: 'origin/main'
    })
  ).rejects.toBe(refusal)
  expect(broadcastWhenRefusedWslDistroRuns).toHaveBeenCalledWith(
    refusal,
    expect.objectContaining({ key: 'git-branch-compare' })
  )
})

it("lets a refused compare's wait lapse once no project uses that distro", async () => {
  const handlers = new Map<string, IpcHandleListener>()
  const ipc: IpcHandleRegistrar = { handle: (channel, listener) => handlers.set(channel, listener) }
  let repos = [{ id: 'r1', path: '\\\\wsl.localhost\\orca-qa-f4\\home\\qa\\repo' }]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gate refuses first; only the in-use reader reads getRepos.
  const context = { store: { getRepos: () => repos } } as unknown as FilesystemHandlerContext
  registerGitRemoteCompareHandlers(context, ipc)
  const refusal = new WslDistroStoppedError('orca-qa-f4')
  vi.mocked(assertWslUncPathRunning).mockRejectedValue(refusal)
  vi.mocked(broadcastWhenRefusedWslDistroRuns).mockClear()

  await expect(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: git:branchCompare ignores its event.
    handlers.get('git:branchCompare')?.({} as IpcMainInvokeEvent, {
      worktreePath: repos[0].path,
      baseRef: 'origin/main'
    })
  ).rejects.toBe(refusal)
  const inUse = vi.mocked(broadcastWhenRefusedWslDistroRuns).mock.calls[0]?.[1]?.inUse
  expect(inUse?.()?.has('orca-qa-f4')).toBe(true)
  // The project is removed: the prune pass must see its distro gone and drop the wait.
  repos = []
  expect(inUse?.()?.has('orca-qa-f4')).toBe(false)
})
