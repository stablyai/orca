// A drive-path repo whose workspaces mirror into a WSL distro keys retirements by the mirrored path.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as DistroGate from '../../../wsl/discovery/wsl-background-distro-gate'
import type * as DistroCatalog from '../../../wsl/discovery/distro-catalog'
import type * as RuntimeGitOptions from '../../execution-host/project-runtime-git-options'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { RetiredNameRegistry } from '../../../../shared/worktree/naming/retired-name-registry'

const runningDistros = new Set(['Ubuntu'])
// The waking probe: wslHomeUnlessStopped only reaches it for a running distro.
const getWslHomeAsync = vi.fn(async (distro: string) => `\\\\wsl.localhost\\${distro}\\home\\me`)

vi.mock('../../../wsl/discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroGate>()),
  readWslDistroRunningState: async (distro: string) =>
    runningDistros.has(distro) ? 'running' : 'stopped'
}))
vi.mock('../../../wsl/discovery/distro-catalog', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroCatalog>()),
  getWslHomeAsync: (distro: string) => getWslHomeAsync(distro)
}))
vi.mock('./worktree-retirement-discovery', () => ({
  discoverRetiredWorktreeNames: async () => ({ names: [], complete: true })
}))
vi.mock('../../execution-host/project-runtime-git-options', async (importOriginal) => ({
  ...(await importOriginal<typeof RuntimeGitOptions>()),
  getWorktreeMirrorDistro: (_store: unknown, repo: Repo) =>
    repo.id === 'debian-peer' ? 'Debian' : undefined
}))

import {
  getRetiredNameRegistryForRepo,
  retireGeneratedWorktreeName
} from './worktree-name-retirement'

const platform = process.platform
beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
})
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
  getWslHomeAsync.mockClear()
})

function repo(id: string): Repo {
  return { id, path: `C:\\src\\${id}`, displayName: id, badgeColor: '#000', addedAt: 0 }
}

function createStore() {
  const byRepo = new Map<string, string[]>()
  const byNamespace = new Map<string, string[]>()
  const registry = (names: string[] | undefined): RetiredNameRegistry => ({
    names: names ?? [],
    exhaustedTiers: 0
  })
  return {
    namespaceKeys: () => [...byNamespace.keys()],
    getRetiredWorktreeNameRegistry: (repoId: string) => registry(byRepo.get(repoId)),
    getRetiredWorktreeNameRegistryForNamespace: (key: string) => registry(byNamespace.get(key)),
    mergeRetiredWorktreeNames: () => false,
    addRetiredWorktreeName: (repoId: string, name: string) => {
      byRepo.set(repoId, [...(byRepo.get(repoId) ?? []), name])
    },
    mergeRetiredWorktreeNamesForNamespace: (key: string, names: Iterable<string>) => {
      byNamespace.set(key, [...(byNamespace.get(key) ?? []), ...names])
      return true
    }
  }
}

const unmirrored = { nestWorkspaces: false, workspaceDir: 'C:\\orca\\workspaces' }
const mirrored = { ...unmirrored, wslMirrorDistro: 'Ubuntu' }

it("keeps a removed twin's retired names, including ones stored under the old Windows key", async () => {
  const store = createStore()
  await retireGeneratedWorktreeName(store, repo('twin'), unmirrored, 'legacy-name')
  await retireGeneratedWorktreeName(store, repo('twin'), mirrored, 'mirrored-name')

  const registry = await getRetiredNameRegistryForRepo(store, repo('a'), [repo('a')], mirrored)

  expect([...registry.names].sort()).toEqual(['legacy-name', 'mirrored-name'])
})

it('shares retired names with a registered twin that mirrors into the same distro', async () => {
  const { getRetiredWorktreeNameRegistryForNamespace: _namespaces, ...store } = createStore()
  await retireGeneratedWorktreeName(store, repo('twin'), mirrored, 'peer-name')

  const registry = await getRetiredNameRegistryForRepo(
    store,
    repo('a'),
    [repo('a'), repo('twin')],
    mirrored
  )

  expect(registry.names).toEqual(['peer-name'])
})

it("never starts a peer's stopped mirror distro while creating a workspace", async () => {
  const store = createStore()
  store.addRetiredWorktreeName('debian-peer', 'peer-name')

  await getRetiredNameRegistryForRepo(store, repo('x'), [repo('x'), repo('debian-peer')], mirrored)

  expect(getWslHomeAsync).not.toHaveBeenCalledWith('Debian')
})

it('writes to the mirrored key once a distro listed while stopped has started', async () => {
  // Its own distro: the stopped read holds that distro's state for later reads.
  const fedora = { ...unmirrored, wslMirrorDistro: 'Fedora' }
  const store = createStore()
  await getRetiredNameRegistryForRepo(store, repo('later'), [repo('later')], fedora, {
    passive: true
  })
  runningDistros.add('Fedora')

  await retireGeneratedWorktreeName(store, repo('later'), fedora, 'new-name')

  expect(store.namespaceKeys()).toEqual([
    'local:windows:\\\\wsl.localhost\\fedora\\home\\me\\orca\\workspaces\\orca-retirement-probe'
  ])
})
