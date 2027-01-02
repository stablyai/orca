import { expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { queueWorktreeActivation } from './worktree-activation-queue'
import { runWorktreeAgentActivationGate } from './worktree-agent-activation-gate'

it.each([
  { destination: 'another workspace', switchOwner: false, outcome: 'resumed' },
  { destination: 'another host for the same worktree', switchOwner: true, outcome: 'blocked' }
])('rechecks a pending wake after switching to $destination', async ({ switchOwner, outcome }) => {
  const worktreeId = 'repo::/workspace'
  const { activeWorktreeId, activeWorkspaceExecutionHostId, worktreesByRepo } =
    useAppStore.getState()
  const started = Promise.withResolvers<void>()
  const inventory = Promise.withResolvers<never[]>()
  const resumed: string[] = []
  try {
    useAppStore.setState({
      activeWorktreeId: worktreeId,
      activeWorkspaceExecutionHostId: 'local',
      worktreesByRepo: { repo: [makeWorktree({ id: worktreeId, repoId: 'repo', hostId: 'local' })] }
    })
    const recovery = queueWorktreeActivation(worktreeId, (isCurrent) =>
      runWorktreeAgentActivationGate(worktreeId, {
        isCurrent,
        getState: useAppStore.getState,
        listSessions: () => {
          started.resolve()
          return inventory.promise
        },
        listSurfaceOwners: async () => null,
        resume: (id) => resumed.push(id)
      })
    )
    await started.promise
    useAppStore.setState({
      activeWorktreeId: switchOwner ? worktreeId : 'other::/other',
      activeWorkspaceExecutionHostId: 'ssh:other'
    })
    inventory.resolve([])
    expect(await recovery).toBe(outcome)
    expect(resumed).toEqual(switchOwner ? [] : [worktreeId])
  } finally {
    useAppStore.setState({ activeWorktreeId, activeWorkspaceExecutionHostId, worktreesByRepo })
  }
})

it.each([
  { host: 'local', expected: 'empty' },
  { host: 'runtime:paired', expected: 'blocked' }
] as const)('invalidates stale SSH inventory via $host', async ({ host, expected }) => {
  const worktreeId = 'repo::/workspace'
  const { activeWorktreeId, activeWorkspaceExecutionHostId } = useAppStore.getState()
  const started = Promise.withResolvers<void>()
  const pending = Promise.withResolvers<void>()
  try {
    useAppStore.setState({
      activeWorktreeId: worktreeId,
      activeWorkspaceExecutionHostId: 'ssh:other'
    })
    const previous = queueWorktreeActivation(worktreeId, async (isCurrent) => {
      started.resolve()
      await pending.promise
      return isCurrent() ? 'empty' : 'blocked'
    })
    await started.promise
    useAppStore.setState({ activeWorkspaceExecutionHostId: host })
    const next = queueWorktreeActivation(worktreeId, async () => 'empty')
    if (host === 'local') {
      expect(queueWorktreeActivation(worktreeId, async () => 'blocked')).toBe(next)
    }
    expect(await next).toBe(expected)
    useAppStore.setState({ activeWorkspaceExecutionHostId: 'ssh:other' })
    pending.resolve()
    expect(await previous).toBe('blocked')
  } finally {
    pending.resolve()
    useAppStore.setState({ activeWorktreeId, activeWorkspaceExecutionHostId })
  }
})

it('blocks a failed resume and allows retry', async () => {
  const worktreeId = 'repo::/workspace'
  const { activeWorktreeId, activeWorkspaceExecutionHostId } = useAppStore.getState()
  try {
    useAppStore.setState({ activeWorktreeId: worktreeId, activeWorkspaceExecutionHostId: 'local' })
    const attempts: string[] = []
    const recover = () =>
      queueWorktreeActivation(worktreeId, (isCurrent) =>
        runWorktreeAgentActivationGate(worktreeId, {
          isCurrent,
          getState: useAppStore.getState,
          listSessions: async () => [],
          listSurfaceOwners: async () => null,
          resume: (id) => {
            attempts.push(id)
            if (attempts.length === 1) {
              throw new Error('resume failed')
            }
            return 1
          }
        })
      )
    await expect(recover()).resolves.toBe('blocked')
    expect(attempts).toEqual([worktreeId])
    await expect(recover()).resolves.toBe('resumed')
    expect(attempts).toEqual([worktreeId, worktreeId])
  } finally {
    useAppStore.setState({ activeWorktreeId, activeWorkspaceExecutionHostId })
  }
})
