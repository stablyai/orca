import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAgentCompletionCoordinator } from './agent-completion-coordinator'
import { resetAgentCompletionIdentityStoreForTest } from './agent-completion-identity-store'
import { normalizeAgentStatusEvent } from '@/hooks/ipc-events/agent-status/normalize-agent-status-event'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'

describe('AgentCompletionCoordinator Claude unannounced turn-end handling', () => {
  const disposers: (() => void)[] = []

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)
    resetAgentCompletionIdentityStoreForTest()
  })

  afterEach(() => {
    for (const dispose of disposers.splice(0)) {
      dispose()
    }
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
    disposers.push(() => coordinator.dispose())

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
      const normalized = normalizeAgentStatusEvent(ipc)
      expect(normalized).not.toBeNull()
      coordinator.observeHookStatus({ ...normalized!, stateStartedAt: ipc.stateStartedAt })
    }

    // Monitoring shell: Turn 1 announces once; wakeup Turn 2 ends unannounced -> still 1 total.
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

    // Unclassified done row skipped, then promoted turnCompletedAt announces exactly once.
    vi.advanceTimersByTime(5_000)
    send({ state: 'done', stateStartedAt: 33_000, claudeUnannouncedTurnEnd: true })
    vi.advanceTimersByTime(5_000)
    expect(announcements).toEqual([2_000])

    send({ state: 'done', stateStartedAt: 33_000, turnCompletedAt: 33_000 })
    vi.advanceTimersByTime(5_000)
    expect(announcements).toEqual([2_000, 33_000])

    // Restatement of the same promoted turnCompletedAt must not double-announce.
    send({ state: 'done', stateStartedAt: 33_000, turnCompletedAt: 33_000 })
    vi.advanceTimersByTime(5_000)
    expect(announcements).toEqual([2_000, 33_000])
  })
})
