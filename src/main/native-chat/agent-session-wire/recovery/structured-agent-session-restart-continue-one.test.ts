import { describe, expect, it, vi } from 'vitest'
import { marker } from './testing/structured-agent-session-restart-resume.test-fixture'
import {
  RESTART_CONTINUATION_START_CEILING_MS,
  restartContinueOne
} from './structured-agent-session-restart-continue-one'
import { StructuredAgentSessionResumeAdmission } from './structured-agent-session-restart-resume-runner'
import type {
  StructuredAgentSessionContinuationDeps,
  StructuredAgentSessionContinuationOutcome
} from './structured-agent-session-restart-continuation'
import type { ContinuationSubmission } from './structured-agent-session-continuation-verdict'

// One hung agent start holds one slot only until its capped ceiling ends it; the other chats start
// meanwhile, and the hung one is refused (filed for the next launch to retry), not left pending.

function deps(
  handedOver: (sessionId: string) => Promise<ContinuationSubmission>,
  notes: string[]
): StructuredAgentSessionContinuationDeps {
  return {
    currentFence: () => 1,
    send: async () => ({ ok: true, value: { submission: { dispatchState: 'pending' } } }),
    awaitHandedOver: (sessionId) => handedOver(sessionId),
    awaitSettlement: async () => ({ dispatchState: 'accepted' }),
    awaitDispatched: async () => undefined,
    note: async (_sessionId, text) => {
      notes.push(text)
    },
    liftRestartHold: async () => {},
    logger: { warn: () => {}, error: () => {} }
  }
}

describe('a restart continuation whose agent start hangs', () => {
  it('lets the other chats start and is refused once its capped start ends', async () => {
    const admission = new StructuredAgentSessionResumeAdmission(2)
    const hung = Promise.withResolvers<ContinuationSubmission>()
    const caps: [string, number][] = []
    const released: string[] = []
    const outcomes: StructuredAgentSessionContinuationOutcome[] = []
    const notes: string[] = []
    const verdicts: Promise<void>[] = []
    const continueOne = restartContinueOne({
      deps: () =>
        deps(
          (sessionId) =>
            sessionId === 'hung' ? hung.promise : Promise.resolve({ dispatchState: 'accepted' }),
          notes
        ),
      capStartCeiling: (sessionId, startedFor, ceilingMs) => {
        caps.push([sessionId, ceilingMs])
        expect(startedFor).toBe(`continuation:${sessionId}`)
        return () => released.push(sessionId)
      },
      settled: async (outcome) => {
        outcomes.push(outcome)
      },
      verdicts
    })
    const run = (sessionId: string) =>
      admission
        .run(sessionId, 'launch', () =>
          continueOne(marker({ sessionId }), `continuation:${sessionId}`, 'operation')
        )
        .catch(() => undefined)
    const hungRun = run('hung')
    // Two slots: the hung start holds one, the other chats go through the second in turn.
    await Promise.all([run('first'), run('second')])
    await Promise.all(verdicts)
    expect(outcomes.map((outcome) => [outcome.sessionId, outcome.outcome])).toEqual([
      ['first', 'continued'],
      ['second', 'continued']
    ])
    expect(caps).toContainEqual(['hung', RESTART_CONTINUATION_START_CEILING_MS])
    // The cap fires: the start is stopped and its handover rejected.
    hung.resolve({ dispatchState: 'rejected', reason: 'hostStopped' })
    await hungRun
    expect(outcomes.at(-1)).toMatchObject({ sessionId: 'hung', outcome: 'refused' })
    expect(released).toEqual(['first', 'second', 'hung'])
    // The chat says why; the next launch takes it again.
    expect(notes.some((text) => text.includes("couldn't continue"))).toBe(true)
  })
})

it.each(['handover', 'answer'] as const)(
  'bounds the automatic %s wait and releases the startup slot',
  async (phase) => {
    const controller = new AbortController()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal)
    const reached = Promise.withResolvers<void>()
    const never = Promise.withResolvers<ContinuationSubmission>()
    const wait = () => {
      reached.resolve()
      return never.promise
    }
    const refused: StructuredAgentSessionContinuationOutcome[] = []
    const onTimeout = vi.fn()
    const release = vi.fn()
    const verdicts: Promise<void>[] = []
    const provider = deps(
      phase === 'handover' ? wait : async () => ({ dispatchState: 'pending' }),
      []
    )
    if (phase === 'answer') {
      provider.awaitSettlement = wait
    }
    const continueOne = restartContinueOne({
      deps: () => provider,
      automatic: true,
      capStartCeiling: () => release,
      settled: async (outcome) => {
        refused.push(outcome)
      },
      onTimeout,
      verdicts
    })
    try {
      const started = continueOne(marker({ sessionId: 'silent' }), 'continuation', 'launch')
      await reached.promise
      if (phase === 'answer') {
        await started
        expect(release).toHaveBeenCalledTimes(1)
      }
      controller.abort()
      await started
      await Promise.all(verdicts)
      expect(release).toHaveBeenCalledTimes(1)
      expect(timeout).toHaveBeenCalledWith(RESTART_CONTINUATION_START_CEILING_MS)
      expect(onTimeout).toHaveBeenCalledExactlyOnceWith('silent', 'continuation')
      expect(refused).toEqual([{ sessionId: 'silent', outcome: 'unknown' }])
    } finally {
      timeout.mockRestore()
    }
  }
)
