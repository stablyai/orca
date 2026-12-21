// Finishing a delete begun before restart is no user act: it waits on the distro its Git runs in.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as DistroGate from '../../../wsl/discovery/wsl-background-distro-gate'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { WorktreeRemovalRecord } from '../../../workspaces/removal/worktree-removal-records'

const { runtime } = vi.hoisted((): { runtime: { wslDistro?: string } } => ({ runtime: {} }))
vi.mock('../../../wsl/discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroGate>()),
  readWslDistroRunningState: async () => 'stopped'
}))
vi.mock('./runtime-interrupted-local-worktree-removal', () => ({
  localRemovalRepo: () => ({ id: 'repo', path: 'C:\\src\\app' })
}))
vi.mock('../../../workspaces/execution-host/project-runtime-git-options', () => ({
  getLocalProjectWorktreeGitOptions: () => runtime
}))

import { interruptedRemovalStoppedDistro } from './interrupted-removal-stopped-distro'
import { resetWslStoppedDistroHoldsForTests } from '../../../wsl/filesystem/wsl-stopped-distro-hold'

const platform = process.platform
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked repo lookup and runtime options never read the store.
const store = {} as RuntimeStore

function record(worktreePath: string): WorktreeRemovalRecord {
  return {
    worktreeId: `repo::${worktreePath}`,
    repoId: 'repo',
    repoPath: 'C:\\src\\app',
    worktreePath,
    branch: 'feature',
    head: '',
    deleteBranch: false,
    force: true,
    requestedAt: 0
  }
}

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  resetWslStoppedDistroHoldsForTests()
})

afterEach(() => {
  delete runtime.wslDistro
  Object.defineProperty(process, 'platform', { value: platform })
})

it("holds a Windows-drive project's removal on its stopped WSL runtime distro", async () => {
  runtime.wslDistro = 'Ubuntu'

  expect(await interruptedRemovalStoppedDistro(store, record('C:\\src\\app-feature'))).toBe(
    'Ubuntu'
  )
})

it('holds a removal whose checkout lives in a stopped distro', async () => {
  expect(
    await interruptedRemovalStoppedDistro(
      store,
      record('\\\\wsl.localhost\\Debian\\home\\dev\\app-feature')
    )
  ).toBe('Debian')
})
