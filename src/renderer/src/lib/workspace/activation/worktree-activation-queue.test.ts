import { expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import { queueWorktreeActivation } from './worktree-activation-queue'
import { runWorktreeAgentActivationGate } from './worktree-agent-activation-gate'

it('discards an empty PTY inventory if another host owns the selected worktree before recovery', async () => {
  const worktreeId = 'repo::/workspace'
  const { activeWorktreeId, activeWorkspaceExecutionHostId } = useAppStore.getState()
  const started = Promise.withResolvers<void>()
  const inventory = Promise.withResolvers<never[]>()
  const resumed: string[] = []
  try {
    useAppStore.setState({
      activeWorktreeId: worktreeId,
      activeWorkspaceExecutionHostId: 'ssh:other'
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
    useAppStore.setState({ activeWorkspaceExecutionHostId: 'local' })
    inventory.resolve([])
    expect(await recovery).toBe('blocked')
    expect(resumed).toEqual([])
  } finally {
    useAppStore.setState({ activeWorktreeId, activeWorkspaceExecutionHostId })
  }
})
