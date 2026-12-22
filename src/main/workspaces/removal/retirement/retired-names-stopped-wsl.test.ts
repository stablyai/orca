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

function repo(id: string, path: string): Repo {
  return { id, path, displayName: id, badgeColor: '#000', addedAt: 0 }
}

// Shaped like the real store: namespace reads and a peer with retirements both resolve collision keys.
const store = {
  getRetiredWorktreeNameRegistry: (repoId: string) => ({ names: [repoId], exhaustedTiers: 0 }),
  getRetiredWorktreeNameRegistryForNamespace: () => ({ names: [], exhaustedTiers: 0 }),
  mergeRetiredWorktreeNames: () => false
}

it.each([
  ['a drive-path repo mirrored into', 'C:\\src'],
  ['a repo inside', '\\\\wsl.localhost\\Ubuntu\\home\\me\\src']
])('lists retired names of %s a stopped distro without probing its home', async (_kind, root) => {
  const own = repo('repo-a', `${root}\\a`)
  const peer = repo('repo-b', `${root}\\b`)

  const registry = await getRetiredNameRegistryForRepo(
    store,
    own,
    [own, peer],
    { nestWorkspaces: false, workspaceDir: 'C:\\orca\\workspaces', wslMirrorDistro: 'Ubuntu' },
    { passive: true }
  )

  expect(getWslHomeAsync).not.toHaveBeenCalled()
  expect([...registry.names].sort()).toEqual(['repo-a', 'repo-b'])
})
