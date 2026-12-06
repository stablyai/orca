import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAgentCompletionCoordinator } from './agent-completion-coordinator'
import { resetAgentCompletionIdentityStoreForTest } from './agent-completion-identity-store'
import { normalizeAgentStatusEvent } from '@/hooks/ipc-events/agent-status/normalize-agent-status-event'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'

describe('AgentCompletionCoordinator Claude unannounced turn-end handling', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)
    resetAgentCompletionIdentityStoreForTest()
  })

  afterEach(() => {
    resetAgentCompletionIdentityStoreForTest()
    vi.useRealTimers()
  })

  it('skips claudeUnannouncedTurnEnd done rows and announces once when promoted to turnCompletedAt', () => {
    const paneKey = 'tab-claude:11111111-1111-4111-8111-111111111111'
    const announcements: (number | undefined)[] = []
    const lifecycleStates: string[] = []
    const coordinator = createAgentCompletionCoordinator({
      paneKey,
      statusLane: 'hook',
      getPtyId: () => 'pty-1',
      inspectProcess: async () => ({ foregroundProcess: null, hasChildProcesses: false }),
      dispatchHookLifecycle: (payload) => lifecycleStates.push(payload.state),
      dispatchCompletion: (_title, meta) => announcements.push(meta?.agentStatus?.turnCompletedAt),
      isLive: () => true
    })
    const send = (row: Partial<AgentStatusIpcPayload> & Pick<AgentStatusIpcPayload, 'state'>) => {
      const ipc: AgentStatusIpcPayload = {
        paneKey,
        connectionId: null,
        receivedAt: Date.now(),
        stateStartedAt: Date.now(),
        prompt: 'run sleep 20',
        agentType: 'claude',
        ...row
      }
      coordinator.observeHookStatus({
        ...normalizeAgentStatusEvent(ipc)!,
        stateStartedAt: ipc.stateStartedAt
      })
    }
    try {
      send({ state: 'working', stateStartedAt: 1_000 })
      send({
        state: 'working',
        workingMode: 'monitoring',
        stateStartedAt: 1_000,
        turnCompletedAt: 2_000
      })
      expect(announcements).toEqual([2_000])

      vi.advanceTimersByTime(20_000)
      send({ state: 'working', stateStartedAt: 22_000 })
      send({ state: 'done', stateStartedAt: 23_000, claudeUnannouncedTurnEnd: true })
      vi.advanceTimersByTime(5_000)
      expect(announcements).toEqual([2_000])
      expect(lifecycleStates.at(-1)).toBe('done')

      vi.advanceTimersByTime(5_000)
      send({ state: 'done', stateStartedAt: 33_000, claudeUnannouncedTurnEnd: true })
      vi.advanceTimersByTime(5_000)
      expect(announcements).toEqual([2_000])

      send({ state: 'done', stateStartedAt: 33_000, turnCompletedAt: 33_000 })
      send({ state: 'done', stateStartedAt: 33_000, turnCompletedAt: 33_000 })
      vi.advanceTimersByTime(5_000)
      expect(announcements).toEqual([2_000, 33_000])
    } finally {
      coordinator.dispose()
    }
  })
})
