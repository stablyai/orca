import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAgentCompletionCoordinator } from './agent-completion-coordinator'
import { resetAgentCompletionCoordinatorIdentitiesForTest } from './agent-completion-identity-store'

const HOOK_DONE_QUIET_MS = 1_500

describe('agent completion coordinator stamped turn boundary', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
  })
  afterEach(() => {
    resetAgentCompletionCoordinatorIdentitiesForTest()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it.each(['before', 'after'] as const)(
    'does not let a sibling OSC all-clear arriving %s the host stamp duplicate it',
    (allClearOrder) => {
      const dispatchCompletion = vi.fn()
      const localCoordinator = createAgentCompletionCoordinator({
        paneKey: 'tab-1:leaf-1',
        getPtyId: () => 'pty-1',
        inspectProcess: vi.fn(),
        dispatchCompletion,
        isLive: () => true
      })
      const hostCoordinator = createAgentCompletionCoordinator({
        paneKey: 'tab-1:leaf-1',
        getPtyId: () => 'pty-1',
        inspectProcess: vi.fn(),
        dispatchCompletion,
        isLive: () => true
      })

      localCoordinator.observeHookStatus({
        state: 'working',
        prompt: 'review the PR',
        agentType: 'claude',
        stateStartedAt: 5_000
      })
      hostCoordinator.observeHookStatus({
        state: 'working',
        prompt: 'review the PR',
        agentType: 'claude',
        stateStartedAt: 2_000
      })
      if (allClearOrder === 'before') {
        localCoordinator.observeHookStatus({
          state: 'done',
          prompt: 'review the PR',
          agentType: 'claude',
          stateStartedAt: 5_500
        })
      }
      hostCoordinator.observeHookStatus({
        state: 'working',
        prompt: 'review the PR',
        agentType: 'claude',
        lastAssistantMessage: 'Review complete.',
        stateStartedAt: 2_000,
        turnCompletedAt: 2_500
      })
      expect(dispatchCompletion).toHaveBeenCalledTimes(1)

      if (allClearOrder === 'after') {
        localCoordinator.observeHookStatus({
          state: 'done',
          prompt: 'review the PR',
          agentType: 'claude',
          stateStartedAt: 5_500
        })
      }
      vi.advanceTimersByTime(HOOK_DONE_QUIET_MS)

      expect(dispatchCompletion).toHaveBeenCalledTimes(1)
    }
  )

  it('announces a background-task wakeup the person joined while work held it open', () => {
    const dispatchCompletion = vi.fn()
    const coordinator = createAgentCompletionCoordinator({
      paneKey: 'tab-1:leaf-1',
      getPtyId: () => 'pty-1',
      inspectProcess: vi.fn(),
      dispatchCompletion,
      isLive: () => true
    })
    const row = { prompt: 'watch', agentType: 'claude' } as const
    coordinator.observeHookStatus({ ...row, state: 'working', stateStartedAt: 1_000 })
    coordinator.observeHookStatus({
      ...row,
      state: 'working',
      stateStartedAt: 1_000,
      turnCompletedAt: 2_000
    })
    expect(dispatchCompletion).toHaveBeenCalledTimes(1)

    const wakeup = { state: 'working', taskWakeup: true, stateStartedAt: 3_000 } as const
    coordinator.observeHookStatus({
      ...row,
      state: 'working',
      stateStartedAt: 1_000,
      mainAgent: wakeup
    })
    coordinator.observeHookStatus({
      ...row,
      state: 'working',
      stateStartedAt: 1_000,
      mainAgent: { ...wakeup, state: 'done', stateStartedAt: 4_000 }
    })
    vi.advanceTimersByTime(HOOK_DONE_QUIET_MS)
    expect(dispatchCompletion).toHaveBeenCalledTimes(1)

    coordinator.observeHookStatus({
      ...row,
      prompt: 'also this',
      state: 'working',
      stateStartedAt: 1_000,
      turnCompletedAt: 4_000,
      mainAgent: { state: 'done', stateStartedAt: 4_000 }
    })
    vi.advanceTimersByTime(HOOK_DONE_QUIET_MS)
    expect(dispatchCompletion).toHaveBeenCalledTimes(2)
  })

  it('announces the next turn that started carrying the last held end', () => {
    const dispatchCompletion = vi.fn()
    const coordinator = createAgentCompletionCoordinator({
      paneKey: 'tab-1:leaf-1',
      getPtyId: () => 'pty-1',
      inspectProcess: vi.fn(),
      dispatchCompletion,
      isLive: () => true
    })
    const row = { agentType: 'claude' } as const
    coordinator.observeHookStatus({ ...row, prompt: 'a', state: 'working', stateStartedAt: 1_000 })
    coordinator.observeHookStatus({
      ...row,
      prompt: 'b',
      state: 'working',
      stateStartedAt: 1_000,
      turnCompletedAt: 2_000,
      mainAgent: { state: 'working', stateStartedAt: 3_000 }
    })
    expect(dispatchCompletion).toHaveBeenCalledTimes(1)

    coordinator.observeHookStatus({
      ...row,
      prompt: 'b',
      state: 'working',
      stateStartedAt: 1_000,
      turnCompletedAt: 4_000,
      mainAgent: { state: 'done', stateStartedAt: 4_000 }
    })
    vi.advanceTimersByTime(HOOK_DONE_QUIET_MS)
    expect(dispatchCompletion).toHaveBeenCalledTimes(2)
  })

  it('announces when a late human prompt reclassifies a cancelled quiet wakeup end', () => {
    const dispatchCompletion = vi.fn()
    const coordinator = createAgentCompletionCoordinator({
      paneKey: 'tab-1:leaf-1',
      getPtyId: () => 'pty-1',
      inspectProcess: vi.fn(),
      dispatchCompletion,
      isLive: () => true
    })
    const row = { agentType: 'claude', prompt: '', stateStartedAt: 2_000 } as const
    coordinator.observeHookStatus({
      ...row,
      state: 'working',
      mainAgent: { state: 'working', stateStartedAt: 1_000 }
    })
    // Unclassified Stop queues completion inside the quiet window.
    coordinator.observeHookStatus({
      ...row,
      state: 'done',
      mainAgent: { state: 'done', stateStartedAt: 2_000 }
    })
    // Late task-notification cancels the queued wakeup completion.
    coordinator.observeHookStatus({
      ...row,
      state: 'done',
      mainAgent: { state: 'done', taskWakeup: true, stateStartedAt: 2_000 }
    })
    vi.advanceTimersByTime(HOOK_DONE_QUIET_MS)
    expect(dispatchCompletion).toHaveBeenCalledTimes(0)

    // Late human prompt on the same turn reclassifies it as person-owned with the same end timestamp.
    coordinator.observeHookStatus({
      ...row,
      prompt: 'also this',
      state: 'done',
      mainAgent: { state: 'done', stateStartedAt: 2_000 }
    })
    vi.advanceTimersByTime(HOOK_DONE_QUIET_MS)
    expect(dispatchCompletion).toHaveBeenCalledTimes(1)
  })
})
