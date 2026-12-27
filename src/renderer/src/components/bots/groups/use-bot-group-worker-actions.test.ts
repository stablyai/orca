import { describe, expect, it, vi } from 'vitest'
import type { WorkerDockRowView } from '../../native-chat/tools/tasks/dock/WorkerDockRow'
import type { BotGroupMemberWorkerData } from './bot-group-worker-dock-merge'
import { collectStopAllTasks, runProviderStop } from './use-bot-group-worker-actions'

function makeProviderRow(id: string, providerId: string): WorkerDockRowView {
  return {
    kind: 'agent',
    id,
    dispatchId: providerId,
    providerId,
    source: 'session-1',
    name: 'Subagent',
    title: 'Subagent',
    model: 'claude-sonnet',
    state: 'running',
    changedAt: 1_000,
    startedAt: 1_000,
    reason: null,
    settlement: null,
    resultId: null,
    stoppable: true,
    ownerActionsAvailable: true
  }
}

function makeMember(overrides: Partial<BotGroupMemberWorkerData>): BotGroupMemberWorkerData {
  return {
    sessionId: 'bot-group-member-1',
    botName: 'Linden',
    party: 'orca_session_id:bot-group-member-1',
    available: true,
    hasWorkerDockOpen: true,
    incomplete: false,
    offersStopAll: false,
    workerRows: new Map(),
    workerIdentities: [],
    providerRows: [],
    providerCountIdentities: [],
    elsewhere: [],
    readLosses: () => 0,
    ...overrides
  }
}

describe('runProviderStop', () => {
  it('throws when the shared mutation adapter resolves to null', async () => {
    const stop = vi.fn(async () => null)

    await expect(runProviderStop(stop, "Can't stop now", 'task-1')).rejects.toThrow(
      "Can't stop now"
    )
    expect(stop).toHaveBeenCalledWith('task-1')
  })

  it('preserves non-null cancel results', async () => {
    const stop = vi.fn(async () => ({ cancelled: true, turnId: 'background-tasks' }))

    await expect(runProviderStop(stop, "Can't stop now", 'task-2')).resolves.toEqual({
      cancelled: true,
      turnId: 'background-tasks'
    })
  })
})

describe('collectStopAllTasks', () => {
  it('rejects null stop outcomes for both untargeted and targeted members while preserving successes', async () => {
    const untargetedStop = vi.fn(async () => null)
    const targetedStop = vi.fn(async (taskId?: string) =>
      taskId === 'task-fail' ? null : { cancelled: true }
    )
    const members = [
      makeMember({
        sessionId: 'member-untargeted',
        offersStopAll: true,
        stopBackgroundTask: untargetedStop
      }),
      makeMember({
        sessionId: 'member-targeted',
        offersStopAll: false,
        providerRows: [
          makeProviderRow('row-ok', 'task-ok'),
          makeProviderRow('row-fail', 'task-fail')
        ],
        stopBackgroundTask: targetedStop
      })
    ]

    const tasks = collectStopAllTasks(members, "Can't stop now")
    expect(tasks).toHaveLength(3)

    const results = await Promise.allSettled(tasks.map((run) => run()))

    expect(results[0]?.status).toBe('rejected')
    expect(results[1]).toEqual({ status: 'fulfilled', value: { cancelled: true } })
    expect(results[2]?.status).toBe('rejected')
    expect(untargetedStop).toHaveBeenCalledWith(undefined)
    expect(targetedStop).toHaveBeenCalledWith('task-ok')
    expect(targetedStop).toHaveBeenCalledWith('task-fail')
  })
})
