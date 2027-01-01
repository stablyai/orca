import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { TerminalAgentPhonePush } from '../../push/notifications/terminal-agent-phone-push'
import { startUnrefTimeout } from '#shared/timers/unref-timeout'
import { TerminalAgentTurnNews } from '../../push/notifications/terminal-agent-turn-news'
import { isLimitSwitchContinued, terminalRowTurnEndedAt } from './terminal-outcome-tracking'
import { makeClaudeHarness } from './terminal-usage-limit-claude.test-fixture'
import {
  endHeldCommand,
  heldEnd,
  heldLimit,
  makeRow,
  movedToDone,
  NOW
} from './terminal-usage-limit.test-fixture'
import type { TerminalUsageLimit } from './terminal-usage-limit'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as telemetryClient from '../../../telemetry/client'
import { PANE } from '../../../agent-hooks/server/testing/server.test-fixtures'
import { createClaudeHookGate } from './terminal-usage-limit-gate.test-fixture'

vi.mock('../../../telemetry/client', async (orig) => ({
  ...(await orig<typeof telemetryClient>()),
  track: () => {}
}))

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 24, 18, 0, 0), toFake: ['Date'] })
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('Claude terminal limit delivery', () => {
  const run = async (
    opts: Parameters<typeof makeClaudeHarness>[0],
    step: (
      trigger: TerminalUsageLimit,
      news: TerminalAgentTurnNews<null>,
      alerts: number[],
      setCurrent: (row: AgentStatusIpcPayload) => void
    ) => Promise<void>
  ) => {
    vi.useRealTimers()
    vi.useFakeTimers({ now: NOW })
    const row = opts?.row ?? makeRow()
    const { trigger } = makeClaudeHarness({ row, ...opts })
    const alerts: number[] = []
    let current =
      row.state === 'working' ? makeRow({ state: 'working', mainAgent: undefined }) : row
    const news = new TerminalAgentTurnNews({
      readHookRow: () => trigger.withLimitSwitch(current),
      prepare: () => null,
      deliver: () => alerts.push(Date.now() - NOW),
      setTimer: startUnrefTimeout,
      awaitLimitSwitch: (key, failed) =>
        trigger
          .awaitLimitSwitch(key, terminalRowTurnEndedAt(failed))
          ?.then((outcome) => !isLimitSwitchContinued(outcome)) ?? null
    })
    try {
      if (row.state === 'working') {
        news.observe({ ...heldEnd, heldFailure: undefined })
        current = row
        trigger.observe(heldEnd, row)
        news.observe(heldEnd)
      } else {
        trigger.observe(movedToDone())
        news.observe(movedToDone())
      }
      await step(trigger, news, alerts, (next) => (current = next))
    } finally {
      news.dispose()
    }
  }

  it.each(['success', 'refusal', 'error'])(
    'respects the phone quiet period on %s',
    async (result) => {
      const followup = Promise.withResolvers<boolean>()
      const selection = Promise.withResolvers<undefined>()
      const options =
        result === 'success'
          ? { followup: { deliver: () => followup.promise } }
          : { switchImpl: async () => (result === 'error' ? selection.promise : undefined) }
      await run(options, async (_trigger, _news, alerts) => {
        await vi.advanceTimersByTimeAsync(9_999)
        expect(alerts).toEqual([])
        await vi.advanceTimersByTimeAsync(1)
        expect(alerts).toEqual(result === 'refusal' ? [10_000] : [])
        await vi.advanceTimersByTimeAsync(5_000)
        if (result === 'error') {
          selection.reject(new Error('account selection failed'))
        }
        await vi.advanceTimersByTimeAsync(12_000)
        followup.resolve(true)
        await vi.advanceTimersByTimeAsync(0)
        expect(alerts).toEqual(result === 'success' ? [] : [result === 'error' ? 15_000 : 10_000])
      })
    }
  )

  it.each([true, false])(
    'reports the original held turn once unless it continued (%s)',
    async (continued) => {
      const row = heldLimit()
      row.turnCompletedAt = row.mainAgent!.stateStartedAt - 1
      const followup = Promise.withResolvers<boolean>()
      await run(
        {
          row,
          ...(continued
            ? { followup: { deliver: () => followup.promise } }
            : { switchImpl: async () => undefined })
        },
        async (trigger, news, alerts) => {
          await vi.advanceTimersByTimeAsync(27_000)
          expect(alerts).toEqual(continued ? [] : [10_000])
          followup.resolve(true)
          await vi.advanceTimersByTimeAsync(0)
          await endHeldCommand(trigger, row)
          news.observe(movedToDone())
          await vi.advanceTimersByTimeAsync(10_000)
          expect(alerts).toEqual(continued ? [] : [10_000])
        }
      )
    }
  )

  it.each([
    { label: 'before the quiet period', promptAt: 8_000, turnClock: NOW + 8_000 },
    { label: 'after the quiet period', promptAt: 12_000, turnClock: NOW + 12_000 },
    { label: 'at the failure clock', promptAt: 12_000, turnClock: NOW - 1_000 },
    { label: 'after a clock rollback', promptAt: 12_000, turnClock: NOW - 3_000 }
  ])(
    'drops the waiting failure on a title-first prompt $label',
    async ({ promptAt, turnClock }) => {
      const followup = Promise.withResolvers<boolean>()
      await run(
        {
          row: makeRow({ turnStartedAt: NOW - 2_000 }),
          followup: { deliver: () => followup.promise }
        },
        async (trigger, news, alerts, setCurrent) => {
          const done = movedToDone()
          news.observe({ ...done, from: 'done', to: 'rest', transition: null })
          news.observe({ ...heldEnd, kind: 'seeded', workspace: done.workspace, fromTitle: true })
          await vi.advanceTimersByTimeAsync(promptAt)
          expect(alerts).toEqual([])
          setCurrent(makeRow({ state: 'working', turnStartedAt: turnClock, mainAgent: undefined }))
          news.observe({ ...heldEnd, heldFailure: undefined })
          followup.resolve(false)
          await trigger.awaitLimitSwitch(done.paneKey, NOW - 1000)
          await vi.advanceTimersByTimeAsync(Math.max(0, 10_000 - promptAt))
          expect(alerts).toEqual([])
        }
      )
    }
  )

  it('drops an evicted switch failure when the pane is no longer placed', async () => {
    vi.useRealTimers()
    vi.useFakeTimers({ now: NOW })
    const alerts: string[] = []
    const row = makeRow()
    row.mainAgent!.limitSwitchRegistered = true
    const phone = new TerminalAgentPhonePush({
      hasWindow: () => false,
      isWorkspaceMuted: () => false,
      isPanePlaced: () => false,
      readHookRow: () => row,
      readNotificationSettings: () => undefined,
      readWorkspaceLabels: () => ({}),
      readOrchestration: () => undefined,
      readTerminalTitle: () => null,
      dispatch: (event) => alerts.push(event.title),
      onClientEvent: () => () => {},
      onHostStop: () => () => {},
      setTimer: startUnrefTimeout,
      now: Date.now
    })
    phone.awaitLimitSwitch = () => null
    phone.observe(movedToDone())
    await vi.advanceTimersByTimeAsync(10_000)
    expect(alerts).toEqual([])
  })

  it.each(['prompt first', 'limit first', 'replacement before prompt'])(
    'counts a live Claude limit once with %s',
    async (order) => {
      const g = await createClaudeHookGate()
      try {
        await g.post(PANE, { hook_event_name: 'SessionStart', source: 'startup' })
        await g.post(PANE, { hook_event_name: 'UserPromptSubmit', prompt: 'first' })
        await g.post(PANE, { hook_event_name: 'Stop' })
        const prior = g.detector.latestRow(PANE)!
        const promptId = '11111111-1111-4111-8111-111111111112'
        const prompt = () =>
          g.post(PANE, { hook_event_name: 'UserPromptSubmit', prompt: 'next' }, { promptId })
        const limit = () =>
          g.post(
            PANE,
            {
              hook_event_name: 'StopFailure',
              error: 'rate_limit',
              last_assistant_message: "You've hit your limit · resets 8pm (UTC)"
            },
            { promptId }
          )
        if (order === 'prompt first') {
          await prompt()
        }
        await limit()
        const stopped = g.detector.latestRow(PANE)!
        if (order === 'replacement before prompt') {
          g.launchReplacement(PANE)
          g.trigger.reconcileHydratedPane(PANE)
          await g.accept(PANE)
          expect(g.moves).toEqual(['1:acc-b'])
          return
        }
        if (order === 'limit first') {
          expect(stopped.stateStartedAt).toBe(prior.stateStartedAt)
          expect(stopped.turnEndedAt).toBeGreaterThan(prior.turnEndedAt!)
          await prompt()
        }
        await limit()
        expect(g.moves).toEqual(['1:acc-b'])
        await g.post(PANE, { hook_event_name: 'UserPromptSubmit', prompt: 'new input' })
        await limit()
        expect(g.detector.latestRow(PANE)?.prompt).toBe('new input')
        expect(g.switches).toHaveLength(1)
        await g.accept(PANE)
      } finally {
        g.cleanup()
      }
    }
  )
})
