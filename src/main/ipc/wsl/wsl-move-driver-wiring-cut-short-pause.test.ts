import { expect, it, vi } from 'vitest'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'

vi.mock('electron', () => ({ app: { getPath: () => '/unused' }, ipcMain: {} }))
vi.mock(import('../../window/app-window-registry'), async (importOriginal) => ({
  ...(await importOriginal()),
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only handed to the mocked pause.
  mainWindow: () => ({}) as never
}))
vi.mock(import('../../window/renderer-relays/project-move-pause'), async (importOriginal) => {
  const actual = await importOriginal()
  const slept = { chatFailed: false, receipts: [] }
  return {
    ...actual,
    pauseWorkspacesForProjectMove: async () => {
      throw new actual.ProjectMovePauseError(new Error('project_move_pause_missing_completion'), [
        { ...slept, worktreeId: 'repo-1::/a', terminalsStopped: true },
        { ...slept, worktreeId: 'repo-1::/b' }
      ])
    }
  }
})

const { createWslMoveDriverDeps } = await import('./wsl-move-driver-wiring')

it('says which terminals a pause had ended when the window then failed it', async () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a pause that fails reads neither.
  const [store, runtime] = [{}, {}] as unknown as [Store, OrcaRuntimeService]
  const { quiesce } = createWslMoveDriverDeps(store, runtime, 'user', 'move')
  await expect(quiesce.sleepWorkspaces(['repo-1::/a', 'repo-1::/b'], [])).rejects.toMatchObject({
    message: 'project_move_pause_missing_completion',
    terminalsStoppedIn: ['repo-1::/a']
  })
})
