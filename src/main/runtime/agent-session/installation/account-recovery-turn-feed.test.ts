import { afterEach, expect, it, vi } from 'vitest'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import type { StructuredAgentSessionTurnCompletionSubscriber } from '../../../native-chat/agent-session-wire/observations/structured-agent-session-turn-completion-subscribers'
import { subscribeAccountRecoveryFeed } from './account-recovery-turn-feed'

const SESSION = 'session-1'

function rig() {
  let now = 0
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  const record: AgentSessionRecord = agentSessionRecordFixture({ sessionId: SESSION })
  const subscribers: StructuredAgentSessionTurnCompletionSubscriber[] = []
  const noteTurnSucceeded = vi.fn()
  subscribeAccountRecoveryFeed(
    {
      subscribeTurnCompletions: (subscriber) => {
        subscribers.push(subscriber)
        return () => {}
      }
    },
    { hostId: record.location.executionHostId, getRecord: () => record },
    noteTurnSucceeded
  )
  const subscriber = subscribers[0]
  if (!subscriber) {
    throw new Error('expected a turn-completion subscriber')
  }
  const observed = (at: number, running: boolean) => {
    now = at
    subscriber.onObserved?.(SESSION, running)
  }
  const complete = (at: number, turnId: string, outcome: 'success' | 'failure') => {
    now = at
    subscriber.emit({
      type: 'completion',
      completion: {
        scope: record.location,
        sessionId: SESSION,
        turnId,
        outcome,
        completedAt: at
      }
    })
  }
  const creditedAt = () => noteTurnSucceeded.mock.calls.at(-1)?.[1] as number | undefined
  return { observed, complete, noteTurnSucceeded, creditedAt }
}

afterEach(() => {
  vi.restoreAllMocks()
})

it('keeps the request start across a permission wait instead of crediting the resume time', () => {
  const { observed, complete, noteTurnSucceeded, creditedAt } = rig()

  // The chat starts running at 1000, waits on a permission prompt
  // (chatTurnRunning false) at 2000, resumes at 3000 and settles at 4000.
  // The credited start must stay 1000, not the 3000 resume segment.
  observed(500, false)
  observed(1_000, true)
  observed(2_000, false)
  observed(3_000, true)
  observed(4_000, false)
  complete(4_000, 'turn-1', 'success')

  expect(noteTurnSucceeded).toHaveBeenCalledTimes(1)
  expect(creditedAt()).toBe(1_000)

  // Duplicate completion for the same turn stays suppressed.
  complete(4_100, 'turn-1', 'success')
  expect(noteTurnSucceeded).toHaveBeenCalledTimes(1)
})

it('does not carry a settled failed request start into the next request', () => {
  const { observed, complete, noteTurnSucceeded, creditedAt } = rig()

  observed(500, false)
  observed(1_000, true)
  observed(2_000, false)
  observed(3_000, true)
  observed(4_000, false)
  complete(4_000, 'turn-1', 'failure')
  expect(noteTurnSucceeded).not.toHaveBeenCalled()

  // The next request starts at 9000; its success credits 9000, not the
  // failed request's 1000 start carried over the permission wait.
  observed(9_000, true)
  observed(10_000, false)
  complete(10_000, 'turn-2', 'success')

  expect(noteTurnSucceeded).toHaveBeenCalledTimes(1)
  expect(creditedAt()).toBe(9_000)
})
