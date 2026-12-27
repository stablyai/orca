// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { AgentSessionCancelResult } from '#shared/agent-session/agent-session-wire'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import {
  NativeChatViewTabContext,
  releaseNativeChatViewTabs
} from '../../native-chat/pane/ownership/native-chat-view-memory'
import type { WorkerDockRowView } from '../../native-chat/tools/tasks/dock/WorkerDockRow'
import type { BotGroupMemberWorkerData } from './bot-group-worker-dock-merge'
import {
  collectStopAllTasks,
  runProviderStop,
  useBotGroupWorkerActions
} from './use-bot-group-worker-actions'

const TAB = { tabId: 'group-tab-1', worktreeId: 'wt-group', conversation: 'room:group-1' }
const TARGET = { kind: 'local' as const }

function setTabs(ids: readonly string[]): void {
  useAppStore.setState({
    unifiedTabsByWorktree: {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tab view memory reads only tab IDs.
      [TAB.worktreeId]: ids.map((id) => ({ id }) as Tab)
    }
  })
}

const inTab = ({ children }: { children: ReactNode }) =>
  createElement(NativeChatViewTabContext, { value: TAB }, children)

beforeEach(() => setTabs([TAB.tabId]))
afterEach(() => {
  cleanup()
  releaseNativeChatViewTabs([TAB.tabId])
})

function makeProviderRow(
  id: string,
  providerId: string,
  overrides: Partial<WorkerDockRowView> = {}
): WorkerDockRowView {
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
    ownerActionsAvailable: true,
    ...overrides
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

function ownerMapFor(
  members: readonly BotGroupMemberWorkerData[]
): ReadonlyMap<string, BotGroupMemberWorkerData> {
  const owners = new Map<string, BotGroupMemberWorkerData>()
  for (const member of members) {
    for (const row of member.providerRows) {
      owners.set(row.id, member)
    }
  }
  return owners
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

  it('skips finished or replaced targeted invocations on retry without stopping a reused provider ID', async () => {
    const targetedStop = vi.fn(async () => ({ cancelled: true }))
    let liveMembers = [
      makeMember({
        sessionId: 'member-targeted',
        providerRows: [
          makeProviderRow('row-inv-1', 'reused-id'),
          makeProviderRow('row-inv-2', 'still-live')
        ],
        stopBackgroundTask: targetedStop
      })
    ]

    const tasks = collectStopAllTasks(liveMembers, "Can't stop now", () => liveMembers)
    expect(tasks).toHaveLength(2)

    // Before retry, row-inv-1 ends and a new invocation reuses the same provider ID.
    liveMembers = [
      makeMember({
        sessionId: 'member-targeted',
        providerRows: [
          makeProviderRow('row-inv-1-replacement', 'reused-id'),
          makeProviderRow('row-inv-2', 'still-live')
        ],
        stopBackgroundTask: targetedStop
      })
    ]

    const results = await Promise.allSettled(tasks.map((run) => run()))

    expect(results).toEqual([
      { status: 'fulfilled', value: { cancelled: false } },
      { status: 'fulfilled', value: { cancelled: true } }
    ])
    expect(targetedStop).toHaveBeenCalledTimes(1)
    expect(targetedStop).toHaveBeenCalledWith('still-live')
  })

  it('blocks untargeted retry when new work starts and skips when original work ends', async () => {
    const untargetedStop = vi.fn(async () => ({ cancelled: true }))
    const originalRow = makeProviderRow('row-orig', 'task-orig')
    let liveMembers = [
      makeMember({
        sessionId: 'member-untargeted',
        offersStopAll: true,
        providerRows: [originalRow],
        stopBackgroundTask: untargetedStop
      })
    ]

    const [run] = collectStopAllTasks(liveMembers, "Can't stop now", () => liveMembers)

    // A new task starts before retry -> untargeted Stop must be blocked.
    liveMembers = [
      makeMember({
        sessionId: 'member-untargeted',
        offersStopAll: true,
        providerRows: [originalRow, makeProviderRow('row-new', 'task-new')],
        stopBackgroundTask: untargetedStop
      })
    ]
    await expect(run()).rejects.toThrow("Can't stop now")
    expect(untargetedStop).not.toHaveBeenCalled()

    // Unlisted work appearing after capture also blocks retry.
    liveMembers = [
      makeMember({
        sessionId: 'member-untargeted',
        offersStopAll: true,
        incomplete: true,
        providerRows: [originalRow],
        stopBackgroundTask: untargetedStop
      })
    ]
    await expect(run()).rejects.toThrow("Can't stop now")
    expect(untargetedStop).not.toHaveBeenCalled()

    // Once the original work finishes with no new work, retry skips cleanly.
    liveMembers = [
      makeMember({
        sessionId: 'member-untargeted',
        offersStopAll: false,
        providerRows: [],
        stopBackgroundTask: untargetedStop
      })
    ]
    await expect(run()).resolves.toEqual({ cancelled: false })
    expect(untargetedStop).not.toHaveBeenCalled()
  })
})

describe('useBotGroupWorkerActions', () => {
  it('binds single-row provider Stop retries to the original invocation', async () => {
    const stopTask = vi.fn(async () => ({ cancelled: false, stillRunning: true as const }))
    const originalRow = makeProviderRow('row-orig-1', 'shared-provider-id')
    const initialMembers = [
      makeMember({
        sessionId: 'member-1',
        providerRows: [originalRow],
        stopBackgroundTask: stopTask
      })
    ]

    const { result, rerender } = renderHook(
      ({ members }) => useBotGroupWorkerActions(TARGET, members, ownerMapFor(members)),
      { initialProps: { members: initialMembers }, wrapper: inTab }
    )

    await act(async () => {
      result.current.onAction(originalRow, 'stop')
      await Promise.resolve()
    })

    expect(stopTask).toHaveBeenCalledTimes(1)
    expect(stopTask).toHaveBeenCalledWith('shared-provider-id')
    expect(result.current.failure?.retry).toBeTypeOf('function')

    // Original invocation ends and a new invocation starts reusing the same providerId.
    const replacedMembers = [
      makeMember({
        sessionId: 'member-1',
        providerRows: [makeProviderRow('row-new-2', 'shared-provider-id')],
        stopBackgroundTask: stopTask
      })
    ]
    rerender({ members: replacedMembers })

    await act(async () => {
      result.current.failure?.retry?.()
      await Promise.resolve()
    })

    expect(stopTask).toHaveBeenCalledTimes(1)
    expect(result.current.failure).toBeNull()
  })

  it('blocks untargeted Stop-all retry and removes Retry when new work appears', async () => {
    const stopTask = vi.fn(async () => ({ cancelled: false, stillRunning: true as const }))
    const originalRow = makeProviderRow('row-orig-1', 'task-1')
    const initialMembers = [
      makeMember({
        sessionId: 'member-untargeted',
        offersStopAll: true,
        providerRows: [originalRow],
        stopBackgroundTask: stopTask
      })
    ]

    const { result, rerender } = renderHook(
      ({ members }) => useBotGroupWorkerActions(TARGET, members, ownerMapFor(members)),
      { initialProps: { members: initialMembers }, wrapper: inTab }
    )

    await act(async () => {
      result.current.onStopAll()
      await Promise.resolve()
    })

    expect(stopTask).toHaveBeenCalledTimes(1)
    expect(result.current.failure?.retry).toBeTypeOf('function')

    // New work starts before Retry.
    rerender({
      members: [
        makeMember({
          sessionId: 'member-untargeted',
          offersStopAll: true,
          providerRows: [originalRow, makeProviderRow('row-new-2', 'task-2')],
          stopBackgroundTask: stopTask
        })
      ]
    })

    await act(async () => {
      result.current.failure?.retry?.()
      await Promise.resolve()
    })

    expect(stopTask).toHaveBeenCalledTimes(1)
    expect(result.current.failure).toBeTruthy()
    expect(result.current.failure?.retry).toBeUndefined()
  })

  it('retains stoppingAll across tab-switch unmount and remount until the original operation settles', async () => {
    let resolveStop!: (value: AgentSessionCancelResult | null) => void
    const stopTask = vi.fn(
      () =>
        new Promise<AgentSessionCancelResult | null>((resolve) => {
          resolveStop = resolve
        })
    )
    const members = [
      makeMember({
        sessionId: 'member-1',
        offersStopAll: true,
        providerRows: [makeProviderRow('row-1', 'task-1')],
        stopBackgroundTask: stopTask
      })
    ]

    const first = renderHook(
      () => useBotGroupWorkerActions(TARGET, members, ownerMapFor(members)),
      { wrapper: inTab }
    )

    act(() => {
      first.result.current.onStopAll()
    })
    expect(first.result.current.stoppingAll).toBe(true)
    expect(stopTask).toHaveBeenCalledTimes(1)

    // User switches away to another tab, unmounting BotGroupWorkerDock.
    first.unmount()

    // User returns before the stop request settles.
    const remounted = renderHook(
      () => useBotGroupWorkerActions(TARGET, members, ownerMapFor(members)),
      { wrapper: inTab }
    )
    expect(remounted.result.current.stoppingAll).toBe(true)

    // Duplicate Stop-all clicks while pending must not launch another request.
    act(() => {
      remounted.result.current.onStopAll()
    })
    expect(stopTask).toHaveBeenCalledTimes(1)

    // Settling the original operation clears stoppingAll on the remounted hook.
    await act(async () => {
      resolveStop({ cancelled: true })
      await Promise.resolve()
    })
    expect(remounted.result.current.stoppingAll).toBe(false)
  })
})
