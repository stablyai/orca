// A project move pauses this computer's rows: a same-id SSH twin of the repo must neither refuse
// the pause as an ambiguous owner nor be slept itself.
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { ProjectMovePauseResponse } from '../../../../../../shared/project/move/project-move-pause'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { createProjectMovePauseFollower } from './project-move-pause-follower'
import { collectTwinHostsAlsoSlept } from './sleep-twin-confirmation'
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

// The user's own Sleep is the opposite: a copy left out keeps its terminals running unseen.
it.each<ExecutionHostId>(['local', 'runtime:env-1'])(
  'sleeps the terminals of every host the dialog names, and no other, from the %s copy',
  (selected) => {
    const paired = (id: string): Worktree => ({
      ...worktree,
      hostId: toRuntimeExecutionHostId(id),
      runtimeOwnerEnvironmentId: id
    })
    const rows: Worktree[] = [{ ...worktree, hostId: 'local' }, paired('env-1'), paired('env-2')]
    useAppStore.setState({
      repos: [
        local,
        ...['env-1', 'env-2', 'env-3'].map((id) => ({
          ...local,
          executionHostId: toRuntimeExecutionHostId(id)
        }))
      ],
      worktreesByRepo: { p1b: rows },
      activeWorktreeId: WT,
      activeWorkspaceExecutionHostId: selected
    })
    const state = useAppStore.getState()
    const named = collectTwinHostsAlsoSlept(
      state,
      rows.filter((row) => row.hostId === selected)
    )
    expect([selected, ...named].sort()).toEqual(['local', 'runtime:env-1', 'runtime:env-2'])
    expect(workspaceSleepTarget(state, WT)).toMatchObject({
      terminalHost: { kind: 'self' },
      twinTerminalHosts: [
        { kind: 'environment', environmentId: 'env-1' },
        { kind: 'environment', environmentId: 'env-2' }
      ]
    })
  }
)
