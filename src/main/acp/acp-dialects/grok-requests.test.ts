import { afterEach, describe, expect, it, vi } from 'vitest'
import { grokRequest } from './grok-requests'
import { OMP_ACP_DIALECT } from './omp-dialect'
import { acpLaunchSpecFor } from '../../agent-acp/acp-launch-registry'
import { RespondToQuestionParams } from '../../../shared/rpc-contract/structured-agent-session/structured-agent-session-question-params'
import { readAgentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'
import { AcpAgentError } from '../transport/acp-errors'
import { deferred, tick } from '../process/testing/acp-scripted-agent.test-support'
import { isAcpReadySession } from '../session/children/acp-structured-child'
import {
  acquireScriptedAcpRun,
  removeScriptedAcpRunFolders
} from '../session/testing/acp-scripted-run.test-fixture'
import { track } from '../../telemetry/client'

vi.mock('../../telemetry/client', () => ({ track: vi.fn(() => true) }))

const BALANCE_402 = 'Request failed (402): Grok Build usage balance exhausted'
const API_402 = 'API error (status 402 Payment Required): usage balance exhausted'
const OTHER_402 = 'API error (status 402 Payment Required): update payment method'
const GROK_SPEC = acpLaunchSpecFor('grok')!
const WEEKLY = 'USAGE_PERIOD_TYPE_WEEKLY'
const MONTHLY = 'USAGE_PERIOD_TYPE_MONTHLY'
const iso = (ms = 3_600_000) => new Date(Date.now() + ms).toISOString()
const billing = (p: number, end: string, type: string | null = WEEKLY, extra?: object) => ({
  config: { creditUsagePercent: p, currentPeriod: { ...(type ? { type } : {}), end }, ...extra }
})
const expectTrack = (props: object) =>
  expect(track).toHaveBeenCalledWith('native_chat_reset_continue', { provider: 'grok', ...props })

afterEach(async () => {
  vi.useRealTimers()
  vi.mocked(track).mockClear()
  await removeScriptedAcpRunFolders()
})

async function openGrokRun(written?: () => Promise<{ ok: true }>) {
  const run = await acquireScriptedAcpRun({
    toolFree: false,
    spec: GROK_SPEC,
    written,
    script: ({ agent }) => {
      agent.on('_x.ai/task/kill', (f) => agent.fail(f, -32601, 'unsupported'))
      agent.on('_x.ai/subagent/cancel', (f) => agent.fail(f, -32601, 'unsupported'))
    }
  })
  if (!isAcpReadySession(run.session)) {
    throw new Error('expected ready Grok session')
  }
  const { session, agent, steps } = run
  type Frame = Parameters<Parameters<typeof agent.on>[1]>[0]
  const send = async (id: string) => {
    const prompt = [{ type: 'text' as const, text: id }]
    session.turns.dispatch({ clientMessageId: id, prompt, requestedAt: 1 }, 'steer')
    await tick()
  }
  const open = (id: string) =>
    agent.notify('_x.ai/queue/changed', { sessionId: 'agent-1', runningPromptId: `prompt:${id}` })
  const complete = (id: string, stop_reason: string, agent_result?: string) =>
    agent.notify('session/update', {
      sessionId: 'agent-1',
      update: {
        sessionUpdate: 'turn_completed',
        prompt_id: `prompt:${id}`,
        stop_reason,
        agent_result
      }
    })
  const fail402 = (f: Frame, message = BALANCE_402) =>
    agent.fail(f, -32603, 'Internal error', { http_status: 402, message })
  const failTurn = (id: string, reply = true, msg = BALANCE_402) =>
    agent.on('session/prompt', (f) => (complete(id, 'error', msg), reply && fail402(f, msg)))
  const rows = () =>
    steps.flatMap((s) => {
      const r =
        s.kind === 'item' && 'body' in s.resolution && 'identity' in s.resolution
          ? s.resolution
          : null
      return r?.body.kind === 'status' &&
        r.identity.provider === 'legacy' &&
        r.identity.recordId.includes('turn-failure')
        ? [{ id: r.identity.recordId, fact: readAgentSessionFailureFact(r.body.failure) }]
        : []
    })
  const ends = () =>
    steps.flatMap((s) =>
      s.kind === 'settlement' &&
      s.resolution.kind === 'timeline-settlement' &&
      s.resolution.ending &&
      'outcome' in s.resolution.ending.end
        ? [s.resolution.ending.end.outcome]
        : []
    )
  const readOf = (id: string) => session.resetReads?.get(session.lane.turnItemId(`prompt:${id}`))
  const next = () => deferred<Frame>()
  return { session, agent, send, open, complete, fail402, failTurn, rows, ends, readOf, next }
}

describe('grokRequest multi-question cards', () => {
  it('accepts and replies to a 5-question ask_user_question prompt end-to-end', () => {
    const questions = Array.from({ length: 5 }, (_, index) => ({
      question: `Question ${index + 1}?`,
      multiSelect: false,
      options: [{ label: `Choice A${index + 1}` }, { label: `Choice B${index + 1}` }]
    }))

    const presentation = grokRequest('_x.ai/ask_user_question', {
      sessionId: 'session-1',
      toolCallId: 'call-5q',
      questions
    })
    expect(presentation?.body.kind).toBe('question')
    if (presentation?.body.kind !== 'question') {
      throw new Error('Expected question presentation')
    }
    expect(presentation.body.questions).toHaveLength(5)

    const answers = presentation.body.questions!.map((question) => ({
      questionId: question.id,
      optionIds: [question.options[1]!.id]
    }))
    expect(
      RespondToQuestionParams.safeParse({
        envelope: {
          sessionId: 'session-1',
          clientOperationId: 'op-5q',
          expectedRuntimeFence: 1,
          payloadFingerprint: '0'.repeat(64)
        },
        itemId: 'item-1',
        expectedRevision: 1,
        answers
      }).success
    ).toBe(true)

    expect(presentation.reply({ kind: 'answers', answers })).toEqual({
      outcome: 'accepted',
      answers: {
        'Question 1?': 'Choice B1',
        'Question 2?': 'Choice B2',
        'Question 3?': 'Choice B3',
        'Question 4?': 'Choice B4',
        'Question 5?': 'Choice B5'
      }
    })
  })
})

describe('Grok usage-limit reset recovery', () => {
  it.each([
    ['notice-then-reply', BALANCE_402, WEEKLY, 'weekly'],
    ['reply-then-notice', API_402, MONTHLY, undefined],
    ['notice-only', 'Request failed (402): usage balance exhausted', null, undefined],
    [
      'reply-then-notice',
      'API error (status 402 Payment Required): insufficient_quota: Grok Build usage balance exhausted',
      WEEKLY,
      'weekly'
    ],
    [
      'reply-then-notice',
      'API error (status 402 Payment Required): RESOURCE_EXHAUSTED: Grok Build usage balance exhausted',
      WEEKLY,
      'weekly'
    ],
    [
      'reply-then-notice',
      'API error (status 402 Payment Required): Some resource has been exhausted: Grok Build usage balance exhausted',
      WEEKLY,
      'weekly'
    ]
  ] as const)(
    'gives one row, one end and one reset_found on %s (%#)',
    async (order, words, type, win) => {
      const r = await openGrokRun()
      const end = `${iso().slice(0, 19)}+00:00`
      const [pFrame, bFrame] = [r.next(), r.next()]
      let calls = 0
      r.agent.on('session/prompt', (f) => pFrame.resolve(f))
      r.agent.on('_x.ai/billing', (f) => ((calls += 1), bFrame.resolve(f)))
      await r.send('p1')
      const frame = await pFrame.promise
      if (order === 'reply-then-notice') {
        r.open('p1')
        await tick()
        r.fail402(frame, words)
        await tick()
      }
      r.complete('p1', 'error', words)
      if (order === 'notice-then-reply') {
        r.fail402(frame, words)
      }
      const [wait, bf] = [r.readOf('p1')?.ready, await bFrame.promise]
      await tick()
      r.agent.reply(bf, billing(100, end, type))
      await wait
      await tick()
      const rows = r.rows()
      const uniq = new Set(rows.map((x) => x.id)).size
      expect([calls, r.ends(), uniq, r.session.turns.running]).toEqual([
        1,
        ['failure'],
        1,
        order === 'notice-only'
      ])
      expect(rows.at(-1)?.fact?.usageLimit).toEqual({
        ...(win ? { window: win } : {}),
        resetsAt: Date.parse(end)
      })
      expectTrack({ result: 'reset_found', prompt_open: order === 'notice-only' })
    }
  )

  it.each([
    ['refused', 'billing_failed', false, null],
    ['notice-only-refused', 'billing_failed', true, null],
    ['hung', 'billing_failed', false, 'hang'],
    ['under-100', 'not_full', false, () => billing(99, iso())],
    ['past-period', 'no_period', false, () => billing(100, iso(-60_000))],
    ['offsetless', 'no_period', false, () => billing(100, iso().slice(0, -1))],
    ['unknown-type', 'no_period', false, () => billing(100, iso(), 'USAGE_PERIOD_TYPE_DAILY')]
  ] as const)(
    'leaves reset unknown and records no_reset on %s',
    async (mode, reason, open, reply) => {
      const r = await openGrokRun()
      if (reply === 'hang') {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      }
      r.failTurn('p1', !open)
      r.agent.on('_x.ai/billing', (f) =>
        reply === null
          ? r.agent.fail(f, -32601, 'unsupported')
          : typeof reply === 'function'
            ? r.agent.reply(f, reply())
            : undefined
      )
      await r.send('p1')
      const wait = r.readOf('p1')?.ready
      if (mode === 'hung') {
        await vi.advanceTimersByTimeAsync(5_000)
      }
      await wait
      await tick()
      const rows = r.rows()
      const last = rows.at(-1)?.fact
      expect([r.ends(), new Set(rows.map((x) => x.id)).size, last?.kind, last?.usageLimit]).toEqual(
        [['failure'], 1, 'usageLimitReached', undefined]
      )
      expectTrack({ result: 'no_reset', reason, prompt_open: open })
    }
  )

  it('keeps 429 with paid credit and quoted/conflicting errors manual, but reads billing when 402 follows 429', async () => {
    const r = await openGrokRun()
    const end = iso(6 * 86_400_000)
    let calls = 0
    const reply = billing(100, end, WEEKLY, {
      prepaidBalance: { val: '1000' },
      onDemandEnabled: true
    })
    r.agent.on('_x.ai/billing', (f) => ((calls += 1), r.agent.reply(f, reply)))
    r.agent.on(
      'session/prompt',
      (f) => (r.complete('p1', 'rate_limit'), r.agent.fail(f, -32003, '429'))
    )
    await r.send('p1')
    const rejected = [
      ['q1', { http_status: 400, message: BALANCE_402 }, false],
      ['q2', { message: `Invalid prompt containing "${BALANCE_402}"` }, true],
      ['q3', { http_status: 402, message: OTHER_402 }, true],
      [
        'q4',
        {
          http_status: 402,
          message: 'Request failed (402): invalid input "usage balance exhausted"'
        },
        true
      ],
      ['q5', { message: 'insufficient_quota: usage balance exhausted' }, true]
    ] as const
    for (const [id, data, notify] of rejected) {
      r.agent.on('session/prompt', (f) => {
        r.open(id)
        if (notify) {
          r.complete(id, 'error', data.message)
        }
        r.agent.fail(f, -32603, 'Internal error', data)
      })
      await r.send(id)
    }
    expect([
      calls,
      r
        .rows()
        .filter((x) => x.id.includes('prompt%3Aq'))
        .some((x) => x.fact)
    ]).toEqual([0, false])
    r.agent.on('session/prompt', (f) => {
      r.complete('p2', 'rate_limit')
      r.fail402(f, 'insufficient_quota: usage balance exhausted')
    })
    await r.send('p2')
    await r.readOf('p2')?.ready
    await tick()
    expect([calls, r.rows().at(-1)?.fact?.usageLimit]).toEqual([
      1,
      { window: 'weekly', resetsAt: Date.parse(end) }
    ])
  })

  it('bounds a stalled write at 5s and isolates overlapping reads, prompt_open, late overwrites and 1,000 finished reads', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let stall: ReturnType<typeof deferred<{ ok: true }>> | null = deferred<{ ok: true }>()
    const r = await openGrokRun(() => stall?.promise ?? Promise.resolve({ ok: true }))
    const end = iso()
    r.failTurn(
      'p0',
      true,
      'API error (status 402 Payment Required): Grok Build usage balance exhausted'
    )
    r.agent.on('_x.ai/billing', (f) => r.agent.reply(f, billing(100, end)))
    await r.send('p0')
    const wait = r.readOf('p0')?.ready
    await vi.advanceTimersByTimeAsync(5_000)
    await wait
    expect(r.session.resetReads?.size).toBe(0)
    stall.resolve({ ok: true })
    stall = null
    await tick()
    expect([
      r.rows().at(-1)?.fact?.usageLimit?.resetsAt,
      vi.mocked(track).mock.calls.length
    ]).toEqual([Date.parse(end), 1])
    vi.useRealTimers()
    vi.mocked(track).mockClear()

    const frames: Parameters<Parameters<typeof r.agent.on>[1]>[0][] = []
    r.agent.on('_x.ai/billing', (f) => frames.push(f))
    r.failTurn('p1')
    await r.send('p1')
    r.failTurn('p2', false)
    await r.send('p2')
    const [r1, r2] = [r.readOf('p1'), r.readOf('p2')]
    expect(Boolean(r1 && r2)).toBe(true)
    const existing = Date.now() + 600_000
    r.session.lane.apply(
      r.session.lane.translator.failures.row('prompt:p1', {
        stopReason: 'rate_limit',
        usageLimit: { resetsAt: existing }
      })
    )
    r.agent.reply(frames[0]!, billing(100, iso(7_200_000)))
    await r1?.ready
    await tick()
    expect(r.rows().findLast((x) => x.id.includes('prompt%3Ap1'))?.fact?.usageLimit).toEqual({
      resetsAt: existing
    })
    expectTrack({ result: 'reset_found', prompt_open: false })
    r.agent.on('_x.ai/billing', (f) => r.agent.fail(f, -32601, 'unsupported'))
    for (let i = 1; i <= 1_000; i += 1) {
      const turn = `prompt:n-${i}`
      r.session.lane.translator.failures.onUnknownReset?.(turn)
      await r.session.resetReads?.get(r.session.lane.turnItemId(turn))?.ready
      if (i === 100 || i === 1_000) {
        expect(r.session.resetReads?.size).toBe(1)
      }
    }
    // Re-asking an open turn after asked-cache eviction must not overwrite or strand it.
    r.session.lane.translator.failures.onUnknownReset?.('prompt:p2')
    expect(r.readOf('p2')).toBe(r2)
    r.session.lane.dispose()
    await r2?.ready
    expect(r.session.resetReads?.size).toBe(0)
  })

  it('keeps OMP reset corrections on later prompt failure', () => {
    const at = Date.UTC(2026, 11, 26, 12, 0, 0)
    const omp = new AcpTimelineTranslator({ sessionId: 'root', dialect: OMP_ACP_DIALECT })
    omp.openPrompt('p1', 1)
    const first = { success: false, finalError: '429 rate limit exceeded retry-after-ms=60000' }
    omp.notification('_omp/retry/end', first, at)
    const second = new AcpAgentError(
      -32603,
      'Provider request failed: 429 weekly rate limit exceeded retry-after-ms=3600000'
    )
    const row = omp.promptFailed('p1', second, at).find((e) => e.type === 'item.update')
    const fact =
      row?.type === 'item.update' && row.body.kind === 'status'
        ? readAgentSessionFailureFact(row.body.failure)
        : undefined
    expect(fact?.usageLimit).toEqual({ window: 'weekly', resetsAt: at + 3_600_000 })
  })
})
