import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../shared/repository/repo-types'
import type { DaemonProvider } from '../daemon/providers/lifecycle/daemon-provider-routing'
import type * as DaemonProviderState from '../daemon/providers/lifecycle/daemon-provider-state'
import { seedRecordedWslMove } from '../persistence/__fixtures__/wsl-mover/wsl-moved-chat-record-seeding'
import type { Store } from '../persistence/loading-store/store'

const daemon = vi.hoisted(() => ({ sessionId: '' }))
vi.mock('../daemon/providers/lifecycle/daemon-provider-state', async (importOriginal) => ({
  ...(await importOriginal<typeof DaemonProviderState>()),
  getDaemonProvider: () =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: hydration only lists the adapter's sessions.
    ({
      listSessions: async () => [{ sessionId: daemon.sessionId, pid: 4242 }]
    }) as unknown as DaemonProvider
}))

import { hydrateLocalPtyRegistryAtBoot } from './hydrate-local-pty-registry'
import { listRegisteredPtys, unregisterPty } from './pty-registry'

let undoMove: () => void

afterEach(() => {
  undoMove()
  unregisterPty(daemon.sessionId)
})

it('keeps a leftover terminal of a moved project registered without local Git', async () => {
  // Nothing is at this path, so a Git listing could not vouch for the workspace.
  const path = join(tmpdir(), 'orca-moved-project-with-no-local-git')
  // Saved rows are respelled with one separator; a running session keeps the spelling it started with.
  const worktreeId = 'moved::W:\\src\\feature'
  daemon.sessionId = `${worktreeId}@@leftover`
  const repo: Repo = { id: 'moved', path, displayName: 'moved', badgeColor: '#000', addedAt: 0 }
  const move = await seedRecordedWslMove({
    kind: 'repo',
    id: repo.id,
    displayName: repo.displayName,
    path,
    distro: 'Ubuntu'
  })
  undoMove = move.cleanup
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: hydration reads only these store members.
  const store = {
    getRepos: () => [repo],
    getProjects: () => [],
    getSettings: () => ({}),
    getAllWorktreeMeta: () => ({ 'moved::W:/src/feature': { hostId: 'local' } }),
    getFolderWorkspaces: () => [],
    getProjectGroups: () => []
  } as unknown as Store

  await hydrateLocalPtyRegistryAtBoot(store)

  expect(listRegisteredPtys()).toMatchObject([{ ptyId: daemon.sessionId, worktreeId, pid: 4242 }])
})
