import { afterEach, expect, it, vi } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import type { DaemonProvider } from '../daemon/providers/lifecycle/daemon-provider-routing'
import type * as DaemonProviderState from '../daemon/providers/lifecycle/daemon-provider-state'
import type * as RepoWorktrees from '../workspaces/catalog/repo-worktrees'
import type { Store } from '../persistence/loading-store/store'

const harness = vi.hoisted(() => {
  const sessionIds: string[] = []
  const gitListedRepoIds: string[] = []
  return { sessionIds, gitListedRepoIds, gitPathsByRepo: new Map<string, string[]>() }
})

vi.mock('../daemon/providers/lifecycle/daemon-provider-state', async (importOriginal) => ({
  ...(await importOriginal<typeof DaemonProviderState>()),
  getDaemonProvider: () =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: hydration only lists daemon sessions.
    ({
      listSessions: async () => harness.sessionIds.map((sessionId) => ({ sessionId, pid: 4242 }))
    }) as unknown as DaemonProvider
}))

vi.mock('../workspaces/catalog/repo-worktrees', async (importOriginal) => ({
  ...(await importOriginal<typeof RepoWorktrees>()),
  listLocalRepoWorktreeGraphStrict: async (repo: Repo) => {
    harness.gitListedRepoIds.push(repo.id)
    return (harness.gitPathsByRepo.get(repo.id) ?? []).map((path) => ({ path }))
  }
}))

const repo = (id: string, extra: Partial<Repo> = {}): Repo => ({
  id,
  path: `/repos/${id}`,
  displayName: id,
  badgeColor: '#000',
  addedAt: 0,
  ...extra
})

afterEach(() => {
  harness.gitListedRepoIds = []
  vi.resetModules()
})

it('uses saved local unarchived rows only when requested and falls back to Git otherwise', async () => {
  harness.sessionIds = [
    'saved::/wt/ok@@1',
    'missing::/wt/none@@1',
    'archived::/wt/arch@@1',
    'archived-co::/wt/gone@@1',
    'shared::/wt/remote@@1',
    'shared::/wt/unstamped@@1'
  ]
  harness.gitPathsByRepo = new Map([
    ['saved', ['/wt/ok']],
    ['missing', ['/wt/none']],
    ['archived', ['/wt/arch']],
    ['archived-co', []],
    ['shared', ['/wt/remote', '/wt/unstamped']]
  ])
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: hydration reads only these store members.
  const store = {
    getRepos: () => [
      repo('saved'),
      repo('missing'),
      repo('archived'),
      repo('archived-co'),
      repo('shared'),
      repo('shared', { executionHostId: 'ssh:other' })
    ],
    getSettings: () => ({}),
    getAllWorktreeMeta: () => ({
      'saved::/wt/ok': { hostId: 'local', isArchived: false },
      'archived::/wt/arch': { hostId: 'local', isArchived: true },
      'archived-co::/wt/gone': {
        hostId: 'local',
        isArchived: false,
        archivedCheckout: { branch: 'feat', archivedAt: 1 }
      },
      'shared::/wt/remote': { hostId: 'ssh:other', isArchived: false },
      'shared::/wt/unstamped': { isArchived: false }
    }),
    getFolderWorkspaces: () => [],
    getProjectGroups: () => []
  } as unknown as Store

  const expectedRegistered = [
    'saved::/wt/ok@@1',
    'missing::/wt/none@@1',
    'archived::/wt/arch@@1',
    'shared::/wt/remote@@1',
    'shared::/wt/unstamped@@1'
  ]

  const [{ hydrateLocalPtyRegistryAtBoot: fastHydrate }, fastRegistry] = await Promise.all([
    import('./hydrate-local-pty-registry'),
    import('./pty-registry')
  ])
  await fastHydrate(store, undefined, true)
  expect(harness.gitListedRepoIds).toEqual(['missing', 'archived', 'archived-co', 'shared'])
  expect(fastRegistry.listRegisteredPtys().map((pty) => pty.ptyId)).toEqual(expectedRegistered)
  for (const pty of fastRegistry.listRegisteredPtys()) {
    fastRegistry.unregisterPty(pty.ptyId)
  }

  harness.gitListedRepoIds = []
  vi.resetModules()

  const [{ hydrateLocalPtyRegistryAtBoot: defaultHydrate }, defaultRegistry] = await Promise.all([
    import('./hydrate-local-pty-registry'),
    import('./pty-registry')
  ])
  await defaultHydrate(store)
  expect(harness.gitListedRepoIds).toEqual([
    'saved',
    'missing',
    'archived',
    'archived-co',
    'shared'
  ])
  expect(defaultRegistry.listRegisteredPtys().map((pty) => pty.ptyId)).toEqual(expectedRegistered)
  for (const pty of defaultRegistry.listRegisteredPtys()) {
    defaultRegistry.unregisterPty(pty.ptyId)
  }
})
