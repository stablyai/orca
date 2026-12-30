import { expect, it } from 'vitest'
import type { AgentTurnFailure } from '#shared/agent-status/lifecycle/main-agent-status'
import { threadMark } from './thread-mark'
import { OPEN_THREADS } from './unified-thread-list-fixture-data'

function failedQoderThread(agentType: 'qoder' | 'qoder-cn', failure?: AgentTurnFailure) {
  const base = OPEN_THREADS.find((thread) => thread.paneEntry !== undefined)
  if (!base?.paneEntry) {
    throw new Error('Expected fixture thread with paneEntry')
  }
  return {
    ...base,
    agentType,
    currentAgentState: null,
    currentAgentEntry: null,
    latestEvent: null,
    paneEntry: {
      ...base.paneEntry,
      agentType,
      state: 'done' as const,
      mainAgent: {
        state: 'done' as const,
        outcome: 'failure' as const,
        stateStartedAt: base.paneEntry.stateStartedAt,
        ...(failure ? { failure } : {})
      }
    }
  }
}

it('marks Qoder English and zh-CN usage-limit failures as limited and generic failures as failed', () => {
  expect(
    threadMark(
      failedQoderThread('qoder', {
        error: 'rate_limit',
        message: 'Usage limit reached for Qwen3.8-Max.\nAccess resets at 3:00 PM (UTC).'
      })
    )
  ).toBe('limited')

  expect(
    threadMark(
      failedQoderThread('qoder-cn', {
        error: 'rate_limit',
        message: 'Qwen3.8-Max 的用量已达上限。\n访问额度将于 2026-10-15 15:00 重置。'
      })
    )
  ).toBe('limited')

  expect(
    threadMark(
      failedQoderThread('qoder', {
        error: 'rate_limit',
        message: 'Too many requests, please retry shortly.'
      })
    )
  ).toBe('failed')

  expect(threadMark(failedQoderThread('qoder'))).toBe('failed')
})
