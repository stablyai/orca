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

  it('throws when the shared mutation adapter reports the task is still running', async () => {
    const stop = vi.fn(async () => ({ cancelled: false, stillRunning: true as const }))

    await expect(runProviderStop(stop, "Can't stop now", 'task-still-running')).rejects.toThrow(
      "Can't stop now"
    )
    expect(stop).toHaveBeenCalledWith('task-still-running')
  })

  it('preserves non-null cancel results when the task is no longer running', async () => {
    const stop = vi.fn(async () => ({ cancelled: true, turnId: 'background-tasks' }))
    const alreadyDone = vi.fn(async () => ({ cancelled: false, turnId: 'background-tasks' }))

    await expect(runProviderStop(stop, "Can't stop now", 'task-2')).resolves.toEqual({
      cancelled: true,
      turnId: 'background-tasks'
    })
    await expect(runProviderStop(alreadyDone, "Can't stop now", 'task-3')).resolves.toEqual({
      cancelled: false,
      turnId: 'background-tasks'
    })
  })
})

describe('collectStopAllTasks', () => {
  it('rejects null and still-running stop outcomes for both untargeted and targeted members while preserving completed stops', async () => {
    const untargetedStop = vi.fn(async () => null)
    const untargetedStillRunning = vi.fn(async () => ({
      cancelled: false,
      stillRunning: true as const
    }))
    const targetedStop = vi.fn(async (taskId?: string) => {
      if (taskId === 'task-fail') {
        return null
      }
      if (taskId === 'task-still-running') {
        return { cancelled: false, stillRunning: true as const }
      }
      if (taskId === 'task-already-ended') {
        return { cancelled: false }
      }
      return { cancelled: true }
    })
    const members = [
      makeMember({
        sessionId: 'member-untargeted',
        offersStopAll: true,
        stopBackgroundTask: untargetedStop
      }),
      makeMember({
        sessionId: 'member-untargeted-still-running',
        offersStopAll: true,
        stopBackgroundTask: untargetedStillRunning
      }),
      makeMember({
        sessionId: 'member-targeted',
        offersStopAll: false,
        providerRows: [
          makeProviderRow('row-ok', 'task-ok'),
          makeProviderRow('row-ended', 'task-already-ended'),
          makeProviderRow('row-fail', 'task-fail'),
          makeProviderRow('row-still-running', 'task-still-running')
        ],
        stopBackgroundTask: targetedStop
      })
    ]

    const tasks = collectStopAllTasks(members, "Can't stop now")
    expect(tasks).toHaveLength(6)

    const results = await Promise.allSettled(tasks.map((run) => run()))

    expect(results[0]?.status).toBe('rejected')
    expect(results[1]?.status).toBe('rejected')
    expect(results[2]).toEqual({ status: 'fulfilled', value: { cancelled: true } })
    expect(results[3]).toEqual({ status: 'fulfilled', value: { cancelled: false } })
    expect(results[4]?.status).toBe('rejected')
    expect(results[5]?.status).toBe('rejected')
    expect(untargetedStop).toHaveBeenCalledWith(undefined)
    expect(untargetedStillRunning).toHaveBeenCalledWith(undefined)
    expect(targetedStop).toHaveBeenCalledWith('task-ok')
    expect(targetedStop).toHaveBeenCalledWith('task-already-ended')
    expect(targetedStop).toHaveBeenCalledWith('task-fail')
    expect(targetedStop).toHaveBeenCalledWith('task-still-running')
  })
})
