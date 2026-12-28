// A project move pauses this computer's rows: a same-id SSH twin of the repo must neither refuse
// the pause as an ambiguous owner nor be slept itself.
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { WorkspaceSleepRequest } from '#shared/workspace/lifecycle/workspace-sleep'
import type { ProjectMovePauseResponse } from '../../../../../../shared/project/move/project-move-pause'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { createProjectMovePauseFollower } from './project-move-pause-follower'
import { sleepWorktrees } from './sleep-worktree-flow'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'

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
  vi.unstubAllGlobals()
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

const paired = (id: string): Worktree => ({
  ...worktree,
  hostId: toRuntimeExecutionHostId(id),
  runtimeOwnerEnvironmentId: id
})
const environment = (environmentId: string) => ({ kind: 'environment', environmentId })

function captureSleeps() {
  const sleep = vi.fn(async (_request: WorkspaceSleepRequest) => [])
  vi.stubGlobal('window', { api: { worktrees: { sleep } } })
  return sleep
}

function confirmDialog(): unknown {
  const { activeModal, modalData, closeModal } = useAppStore.getState()
  expect(activeModal).toBe('confirm-sleep-twin')
  closeModal()
  if (typeof modalData.onConfirm === 'function') {
    modalData.onConfirm()
  }
  return modalData.hostIds
}

// The user's own Sleep is the opposite: a copy left out keeps its terminals running unseen, and one
// stopped without being named is work lost on a machine the user never agreed to touch.
it.each<ExecutionHostId>(['local', 'runtime:env-1'])(
  'stops every host the dialog named, and asks again about one that appears meanwhile, from the %s copy',
  (selected) => {
    const sleep = captureSleeps()
    const local1: Worktree = { ...worktree, hostId: 'local' }
    useAppStore.setState({
      repos: [
        local,
        ...['env-1', 'env-2', 'env-3'].map((id) => ({
          ...local,
          executionHostId: toRuntimeExecutionHostId(id)
        }))
      ],
      worktreesByRepo: { p1b: [local1, paired('env-1')] },
      activeWorktreeId: WT,
      activeWorkspaceExecutionHostId: selected
    })
    const other = selected === 'local' ? 'runtime:env-1' : 'local'

    sleepWorktrees([selected === 'local' ? local1 : paired('env-1')])
    useAppStore.setState({ worktreesByRepo: { p1b: [local1, paired('env-2'), paired('env-1')] } })
    expect(confirmDialog()).toEqual([other])
    expect(sleep).not.toHaveBeenCalled()

    expect(confirmDialog()).toEqual([other, 'runtime:env-2'])
    expect(sleep).toHaveBeenCalledTimes(1)
    const [target] = sleep.mock.calls[0][0].targets
    // The open copy leads.
    const hosts = [{ kind: 'self' }, environment('env-1')]
    const [open, twin] = selected === 'local' ? hosts : hosts.toReversed()
    expect(target.terminalHost).toEqual(open)
    expect(target.twinTerminalHosts).toHaveLength(2)
    expect(target.twinTerminalHosts).toEqual(expect.arrayContaining([twin, environment('env-2')]))
  }
)

it('asks again when a named copy was replaced by a new checkout at the same path', () => {
  const sleep = captureSleeps()
  const local1: Worktree = { ...worktree, hostId: 'local', instanceId: 'desk' }
  const list = (instanceId: string) =>
    useAppStore.setState({
      repos: [local, { ...local, executionHostId: 'runtime:env-1' }],
      worktreesByRepo: { p1b: [local1, { ...paired('env-1'), instanceId }] }
    })
  list('old')
  sleepWorktrees([local1])
  list('new')

  expect(confirmDialog()).toEqual(['runtime:env-1'])
  expect(sleep).not.toHaveBeenCalled()
  confirmDialog()

  const [target] = sleep.mock.calls[0][0].targets
  expect(target.terminalHost).toEqual({ kind: 'self', instanceId: 'desk' })
  expect(target.twinTerminalHosts).toEqual([{ ...environment('env-1'), instanceId: 'new' }])
})

// Both rows picked together need no question, so what changed since the menu opened must raise it.
it('compares picked rows with the listing: a replaced one is asked about, a removed one left out', () => {
  const sleep = captureSleeps()
  const local1: Worktree = { ...worktree, hostId: 'local', instanceId: 'desk' }
  const server = (instanceId: string): Worktree => ({ ...paired('env-1'), instanceId })
  const list = (...rows: Worktree[]) => useAppStore.setState({ worktreesByRepo: { p1b: rows } })
  useAppStore.setState({
    repos: [local, { ...local, executionHostId: 'runtime:env-1' }],
    activeWorktreeId: WT,
    activeWorkspaceExecutionHostId: 'local'
  })
  const picked = [local1, server('old')]

  list(local1, server('new'))
  sleepWorktrees(picked)
  expect(sleep).not.toHaveBeenCalled()
  expect(confirmDialog()).toEqual(['runtime:env-1'])
  expect(sleep.mock.calls[0][0].targets[0].twinTerminalHosts).toEqual([
    { ...environment('env-1'), instanceId: 'new' }
  ])

  list(local1)
  sleepWorktrees(picked)
  expect(sleep.mock.calls[1]?.[0].targets).toEqual([
    {
      worktreeId: WT,
      terminalHost: { kind: 'self', instanceId: 'desk' },
      chatHosts: [{ kind: 'self' }]
    }
  ])
})

it('leaves out a selected copy removed meanwhile, and sleeps the rest', () => {
  const sleep = captureSleeps()
  const local1: Worktree = { ...worktree, hostId: 'local' }
  useAppStore.setState({
    repos: [local, { ...local, executionHostId: 'runtime:env-1' }],
    worktreesByRepo: { p1b: [local1, paired('env-1')] },
    activeWorktreeId: WT,
    activeWorkspaceExecutionHostId: 'local'
  })
  sleepWorktrees([paired('env-1')])
  useAppStore.setState({ worktreesByRepo: { p1b: [local1] } })

  expect(confirmDialog()).toEqual(['local'])

  expect(sleep.mock.calls[0]?.[0].targets).toEqual([
    {
      worktreeId: WT,
      terminalHost: { kind: 'self' },
      chatHosts: [{ kind: 'self' }]
    }
  ])
})

it('keeps out a removed copy, and still names the last checkout, when it asks more than once', () => {
  const sleep = captureSleeps()
  const local1: Worktree = { ...worktree, hostId: 'local' }
  const list = (...rows: Worktree[]) => useAppStore.setState({ worktreesByRepo: { p1b: rows } })
  useAppStore.setState({
    repos: [
      local,
      ...['env-1', 'env-2'].map((id) => ({
        ...local,
        executionHostId: toRuntimeExecutionHostId(id)
      }))
    ]
  })
  list(local1, { ...paired('env-1'), instanceId: 'old' })
  sleepWorktrees([local1])
  list({ ...paired('env-1'), instanceId: 'new' })
  expect(confirmDialog()).toEqual(['runtime:env-1'])
  list({ ...paired('env-1'), instanceId: 'new' }, paired('env-2'))
  confirmDialog()
  expect(sleep).not.toHaveBeenCalled()
  list({ ...paired('env-1'), instanceId: 'new' })
  confirmDialog()

  expect(sleep.mock.calls[0][0].targets).toEqual([
    {
      worktreeId: WT,
      terminalHost: { ...environment('env-1'), instanceId: 'new' },
      chatHosts: [environment('env-1')]
    }
  ])
})

it('does not take a page this desktop shows for a local copy of a paired folder', () => {
  const sleep = captureSleeps()
  const id = 'folder:f1'
  useAppStore.setState({
    folderWorkspaces: [
      {
        id: 'f1',
        projectGroupId: 'g1',
        name: 'f1',
        folderPath: '/srv/f1',
        executionHostId: 'runtime:env-1',
        linkedTask: null,
        comment: '',
        isArchived: false,
        isUnread: false,
        isPinned: false,
        sortOrder: 0,
        lastActivityAt: 0,
        createdAt: 0,
        updatedAt: 0
      }
    ]
  })
  useAppStore.getState().createBrowserTab(id, 'data:text/html,', {
    browserRuntimeEnvironmentId: null,
    activate: false
  })

  sleepWorktrees([{ id, hostId: 'runtime:env-1' }])

  expect(useAppStore.getState().activeModal).not.toBe('confirm-sleep-twin')
  expect(sleep.mock.calls[0][0].targets).toEqual([
    { worktreeId: id, terminalHost: environment('env-1'), chatHosts: [environment('env-1')] }
  ])
})

const remotePty = (environmentId: string) => `remote:${environmentId}@@term_1`
/** Two paired servers and this computer hold the project; `ptyId` is the one terminal this window binds. */
function boundTerminal(rows: Worktree[], ptyId: string | null, active: string | null): void {
  useAppStore.setState({
    repos: [
      local,
      ...['env-1', 'env-2'].map((id) => ({
        ...local,
        executionHostId: toRuntimeExecutionHostId(id)
      }))
    ],
    worktreesByRepo: { p1b: rows },
    tabsByWorktree: { [WT]: [makeTab({ id: 't1', worktreeId: WT })] },
    ptyIdsByTabId: { t1: ptyId ? [ptyId] : [] },
    activeWorktreeId: active,
    activeWorkspaceExecutionHostId: null
  })
}

// Which copy leads decides whose failure keeps the others running, so it must stay the one whose
// terminals this window shows: opened without naming a host, or not open at all.
it.each([
  [WT, 'local-pty', { kind: 'self', instanceId: 'desk' }],
  [null, 'local-pty', { kind: 'self', instanceId: 'desk' }],
  [null, remotePty('env-1'), { ...environment('env-1'), instanceId: 'srv' }],
  // Nothing shows one: the copy the user picked.
  [null, null, { ...environment('env-1'), instanceId: 'srv' }]
])('leads with the copy whose terminals are bound (active %s, pty %s)', (active, ptyId, leader) => {
  const sleep = captureSleeps()
  const server: Worktree = { ...paired('env-1'), instanceId: 'srv' }
  boundTerminal([{ ...worktree, hostId: 'local', instanceId: 'desk' }, server], ptyId, active)

  sleepWorktrees([server])
  confirmDialog()

  const [target] = sleep.mock.calls[0][0].targets
  expect(target.terminalHost).toEqual(leader)
  expect(target.twinTerminalHosts).toHaveLength(1)
})

// A host asked without the checkout it agreed to would stop whatever runs at that path now.
it('asks no host about a confirmed copy that is no longer listed', () => {
  const sleep = captureSleeps()
  const server: Worktree = { ...paired('env-1'), instanceId: 'srv' }
  boundTerminal([server, { ...paired('env-2'), instanceId: 'two' }], null, null)

  sleepWorktrees([server])
  useAppStore.setState({ worktreesByRepo: { p1b: [] } })
  confirmDialog()

  expect(sleep.mock.calls.flatMap(([request]) => request.targets)).toEqual([])
})
