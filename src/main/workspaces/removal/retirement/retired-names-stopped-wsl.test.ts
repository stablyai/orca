// Listing retired names (the new-workspace dialog) is no user act: it never probes a stopped distro's home (E9).
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as DistroGate from '../../../wsl/discovery/wsl-background-distro-gate'
import type * as DistroCatalog from '../../../wsl/discovery/distro-catalog'
import type { Repo } from '../../../../shared/repository/repo-types'

const getWslHomeAsync = vi.fn(async (_distro: string) => '\\\\wsl.localhost\\Ubuntu\\home\\me')

vi.mock('../../../wsl/discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroGate>()),
  readWslDistroRunningState: async () => 'stopped'
}))
vi.mock('../../../wsl/discovery/distro-catalog', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroCatalog>()),
  getWslHomeAsync: (distro: string) => getWslHomeAsync(distro)
}))

import { getRetiredNameRegistryForRepo } from './worktree-name-retirement'

const platform = process.platform
beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
})
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
})

const repo: Repo = {
  id: 'repo-a',
  path: 'C:\\src\\a',
  displayName: 'a',
  badgeColor: '#000',
  addedAt: 0
}

it("lists retired names without probing a stopped mirror distro's home", async () => {
  const store = {
    getRetiredWorktreeNameRegistry: () => ({ names: ['kept'], exhaustedTiers: 0 }),
    mergeRetiredWorktreeNames: () => false
  }

  const registry = await getRetiredNameRegistryForRepo(
    store,
    repo,
    [repo],
    { nestWorkspaces: false, workspaceDir: 'C:\\orca\\workspaces', wslMirrorDistro: 'Ubuntu' },
    { passive: true }
  )

  expect(getWslHomeAsync).not.toHaveBeenCalled()
  expect(registry.names).toEqual(['kept'])
})
