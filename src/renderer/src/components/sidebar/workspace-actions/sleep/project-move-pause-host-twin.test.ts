// A project move pauses this computer's rows: a same-id SSH twin of the repo must neither refuse
// the pause as an ambiguous owner nor be slept itself.
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { ProjectMovePauseResponse } from '../../../../../../shared/project/move/project-move-pause'
import { createProjectMovePauseFollower } from './project-move-pause-follower'
import { workspaceSleepTarget } from './workspace-sleep-target'

const local: Repo = {
  id: 'p1b',
  path: '\\\\wsl.localhost\\Ubuntu\\mnt\\c\\src\\p1b',
  displayName: 'p1b',
  badgeColor: '#000',
  addedAt: 0
}
const WT = `p1b::${local.path}`

const worktree: Worktree = {
  id: WT,
  repoId: 'p1b',
  path: local.path,
  head: 'abc123',
  branch: 'refs/heads/main',
  isBare: false,
  isMainWorktree: true,
  displayName: 'p1b',
  comment: '',
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 0
}

afterEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
})

// Only a host-runtime twin yields a chat host of its own; a directly dialed SSH place runs none.
it("never sleeps the chats of the worktree's same-id twin on another host", async () => {
  useAppStore.setState({
    repos: [local, { ...local, executionHostId: 'runtime:env-1' }],
    worktreesByRepo: {
      p1b: [worktree, { ...worktree, runtimeOwnerEnvironmentId: 'env-1' }]
    }
  })
  const respond = vi.fn((_response: ProjectMovePauseResponse) => {})
  const follower = createProjectMovePauseFollower(respond)

  await follower.request({ requestId: 'r2', protocol: 1, phase: 'prepare', worktreeIds: [WT] })

  expect(respond).toHaveBeenCalledWith(
    expect.objectContaining({
      phase: 'prepare',
      targets: [expect.objectContaining({ chatHosts: [{ kind: 'self' }] })]
    })
  )
})

// An old server says "stopped" for a shell on its own SSH host that it could not reach.
const env = { runtimeOwnerEnvironmentId: 'env-1' }
const serverRepo: Repo = { ...local, executionHostId: 'runtime:env-1' }
it.each<[string, Repo[], Partial<Worktree>[], boolean]>([
  ['on the server itself', [serverRepo], [{ ...env, hostId: 'runtime:env-1' }], true],
  ['on an SSH host behind it', [serverRepo], [{ ...env, hostId: 'ssh:t' }], false],
  ['on an SSH host only the project names', [{ ...serverRepo, connectionId: 't' }], [env], false],
  ['with a second copy here', [local, serverRepo], [env, {}], false],
  [
    'on a place its projects disagree on',
    [serverRepo, { ...serverRepo, connectionId: 't' }],
    [env],
    false
  ]
])('knows a workspace %s', (_case, repos, rows, expected) => {
  useAppStore.setState({
    repos,
    activeWorktreeId: WT,
    activeWorkspaceExecutionHostId: 'runtime:env-1',
    worktreesByRepo: { p1b: rows.map((row) => ({ ...worktree, ...row })) }
  })
  expect(workspaceSleepTarget(useAppStore.getState(), WT)).toMatchObject({
    onlyOnPairedServer: expected
  })
})
