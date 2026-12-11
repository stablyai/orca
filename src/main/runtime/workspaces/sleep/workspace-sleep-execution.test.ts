import { describe, expect, it } from 'vitest'
import type { RuntimeWorktreeTerminalSleepResult } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { WorkspaceSleepTarget } from '../../../../shared/workspace/lifecycle/workspace-sleep'
import '../../../../shared/remote-runtime/remote-runtime-pty-id'
import { WorkspaceLifecycleQueue } from '../lifecycle/workspace-lifecycle-queue'
import type { WorkspaceSleepDeps, WorkspaceSleepQueue } from './workspace-sleep-execution'
import { sleepWorkspaces } from './workspace-sleep-batch'

const SELF = { kind: 'self' } as const
const local = (worktreeId: string): WorkspaceSleepTarget => ({
  worktreeId,
  terminalHost: SELF,
  chatHosts: [SELF]
})
const slept = (ptyIds: string[]): RuntimeWorktreeTerminalSleepResult => ({
  stopped: ptyIds.length,
  stoppedPtyIds: ptyIds,
  livePtyIds: ptyIds,
  postStopVerified: true
})

function deps(overrides: Partial<WorkspaceSleepDeps> = {}) {
  const log: string[] = []
  const all: WorkspaceSleepDeps = {
    notify: (notice) => log.push(`${notice.phase} ${notice.worktreeId}`),
    vmWakeSettled: async () => {},
    sleepOwnTerminals: async (worktreeId) => {
      log.push(`terminals ${worktreeId}`)
      return slept([`pty-${worktreeId}`])
    },
    callEnvironment: () => async () => {
      throw new Error('no server')
    },
    stopOwnChats: async (worktreeId) => {
      log.push(`chats ${worktreeId}`)
      return { stoppedSessionIds: [`chat-${worktreeId}`] }
    },
    suspendVm: async (worktreeId, wanted) => {
      if (wanted()) {
        log.push(`vm ${worktreeId}`)
      }
    },
    ownRecords: () => [],
    watchReopen: () => () => false,
    ...overrides
  }
  return { log, deps: all }
}

function queued(queue = new WorkspaceLifecycleQueue()): WorkspaceSleepQueue {
  return {
    submit: (target, command) => queue.submit(target.worktreeId, command),
    paused: (target) => queue.pausedKeys().includes(target.worktreeId)
  }
}

describe('sleepWorkspaces', () => {
  // #36923: a Sleep asked for while the VM wakes keeps its place in the queue and stops what the
  // woken server runs once the wake is done.

  // The window swaps "Keep awake" for "Wake to continue" the moment a reopen can no longer
  // keep the VM up, never on a timer guess.
  it('tells the window when the VM suspend is committed, and only then', async () => {
    const { log, deps: d } = deps()
    await sleepWorkspaces(d, queued(), { targets: [local('wt')] })
    expect(log.indexOf('suspending wt')).toBeGreaterThan(log.indexOf('chats wt'))
    expect(log.indexOf('suspending wt')).toBeLessThan(log.indexOf('vm wt'))
    expect(log.indexOf('ended wt')).toBeGreaterThan(log.indexOf('vm wt'))

    const reopened = deps({ watchReopen: () => () => true })
    await sleepWorkspaces(reopened.deps, queued(), { targets: [local('wt')] })
    expect(reopened.log).not.toContain('suspending wt')
    expect(reopened.log).not.toContain('vm wt')
  })

  it('keeps a workspace open when its host cannot prove the stop, and pauses its queue', async () => {
    const notices: unknown[] = []
    const { log, deps: d } = deps({
      notify: (notice) => notices.push(notice),
      sleepOwnTerminals: async () => ({
        stopped: 1,
        stoppedPtyIds: ['pty-a'],
        livePtyIds: ['pty-a', 'pty-b'],
        postStopVerified: false,
        postStopFailure: 'terminal_liveness_unavailable'
      })
    })
    const own = new WorkspaceLifecycleQueue()
    const [outcome] = await sleepWorkspaces(d, queued(own), { targets: [local('wt-1')] })
    expect(outcome).toEqual(
      expect.objectContaining({ worktreeId: 'wt-1', failure: 'terminal_liveness_unavailable' })
    )
    // The window rolls back only what was not proven stopped.
    expect(notices.at(-1)).toEqual({
      worktreeId: 'wt-1',
      phase: 'ended',
      slept: false,
      stoppedPtyIds: ['pty-a'],
      records: []
    })
    expect(log).not.toContain('vm wt-1')
    expect(own.pausedKeys().includes('wt-1')).toBe(true)
  })

  it('releases the batch when a delete cancels one workspace’s queued sleep', async () => {
    const own = new WorkspaceLifecycleQueue()
    let releaseHold!: () => void
    const hold = new Promise<void>((resolve) => (releaseHold = resolve))
    void own.submit('wt-2', { kind: 'close', run: () => hold })
    const { log, deps: d } = deps()
    const sleeping = sleepWorkspaces(d, queued(own), { targets: [local('wt-1'), local('wt-2')] })
    await new Promise((resolve) => setTimeout(resolve, 0))
    void own.submit('wt-2', { kind: 'delete', run: async () => undefined })
    const outcomes = await sleeping
    expect(outcomes[1]).toEqual(expect.objectContaining({ failure: 'workspace_deleted' }))
    expect(log).toContain('vm wt-1')
    releaseHold()
  })
})
