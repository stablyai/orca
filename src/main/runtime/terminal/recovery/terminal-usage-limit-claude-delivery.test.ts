import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startUnrefTimeout } from '#shared/timers/unref-timeout'
import type * as telemetryClient from '../../../telemetry/client'
import { PANE } from '../../../agent-hooks/server/testing/server.test-fixtures'
import { TerminalAgentTurnNews } from '../../push/notifications/terminal-agent-turn-news'
import { isLimitSwitchContinued, terminalRowTurnEndedAt } from './terminal-outcome-tracking'
import { createClaudeHookGate } from './terminal-usage-limit-gate.test-fixture'
import { makeClaudeHarness } from './terminal-usage-limit-restart-cases.test-fixture'
import {
  endHeldCommand,
  heldEnd,
  heldLimit,
  makeRow,
  movedToDone,
  NOW,
  observeLimitAlerts,
  PANE_KEY
} from './terminal-usage-limit.test-fixture'
import type { TerminalUsageLimit } from './terminal-usage-limit'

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

  it('waits past 10s on phone for slow switches, keeps 10s on refusal, and tells on switch error', async () => {
    const run = async (
      opts: Parameters<typeof makeClaudeHarness>[0],
      step: (
        trigger: TerminalUsageLimit,
        news: TerminalAgentTurnNews<null>,
        alerts: number[]
      ) => Promise<void>,
      placed = () => true
    ) => {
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
        awaitLimitSwitch: (k, r) =>
          trigger
            .awaitLimitSwitch(
              k,
              row.state === 'working' ? r.stateStartedAt : terminalRowTurnEndedAt(r)
            )
            ?.then((o) => !isLimitSwitchContinued(o) && placed()) ?? null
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
        await step(trigger, news, alerts)
      } finally {
        news.dispose()
      }
    }

    const slow = Promise.withResolvers<boolean>()
    await run({ followup: { deliver: () => slow.promise } }, async (trigger, news, alerts) => {
      news.observe(movedToDone({ from: 'done', to: 'rest', transition: null }))
      await vi.advanceTimersByTimeAsync(27_000)
      expect(alerts).toEqual([])
      slow.resolve(true)
      await trigger.awaitLimitSwitch(PANE_KEY, NOW - 1000)
      await Promise.resolve()
      expect(alerts).toEqual([])
    })

    await run({ switchImpl: async () => undefined }, async (_t, _n, alerts) => {
      await vi.advanceTimersByTimeAsync(9_999)
      expect(alerts).toEqual([])
      await vi.advanceTimersByTimeAsync(1)
      expect(alerts).toEqual([10_000])
    })

    await run(
      {
        switchImpl: async () => {
          throw new Error('boom')
        }
      },
      async (_t, _n, alerts) => {
        await vi.advanceTimersByTimeAsync(10_000)
        expect(alerts).toEqual([10_000])
      }
    )

    const cancel = Promise.withResolvers<boolean>()
    await run({ followup: { deliver: () => cancel.promise } }, async (trigger, news, alerts) => {
      await vi.advanceTimersByTimeAsync(12_000)
      news.observe(movedToDone({ from: 'done', to: 'working', transition: 'prompt-submitted' }))
      cancel.resolve(false)
      await trigger.awaitLimitSwitch(PANE_KEY, NOW - 1000)
      await Promise.resolve()
      expect(alerts).toEqual([])
    })

    await run(
      { switchImpl: async () => undefined },
      async (_t, _n, alerts) => {
        await vi.advanceTimersByTimeAsync(10_000)
        expect(alerts).toEqual([])
      },
      () => false
    )

    vi.useFakeTimers({ now: NOW })
    const failed = heldLimit()
    failed.turnCompletedAt = failed.mainAgent!.stateStartedAt - 1
    const noSpare = makeClaudeHarness({ row: failed, switchImpl: async () => undefined })
    expect(
      await observeLimitAlerts(
        noSpare.trigger,
        failed,
        'open',
        (k, r) =>
          noSpare.trigger
            .awaitLimitSwitch(k, terminalRowTurnEndedAt(r))
            ?.then((o) => !isLimitSwitchContinued(o)) ?? null
      )
    ).toEqual({ alerts: [10_000], finished: 1 })

    const longCmd = heldLimit()
    longCmd.turnCompletedAt = longCmd.mainAgent!.stateStartedAt - 1
    await run(
      { row: longCmd, switchImpl: async () => undefined },
      async (trigger, news, alerts) => {
        await vi.advanceTimersByTimeAsync(10_000)
        expect(alerts).toEqual([10_000])
        await vi.advanceTimersByTimeAsync(5_000)
        await endHeldCommand(trigger, longCmd)
        news.observe(movedToDone())
        await vi.advanceTimersByTimeAsync(10_000)
        expect(alerts).toEqual([10_000])
      }
    )

    const okRow = heldLimit()
    okRow.stateStartedAt = NOW - 5_000
    okRow.turnCompletedAt = okRow.mainAgent!.stateStartedAt - 1
    const heldSlow = Promise.withResolvers<boolean>()
    await run(
      { row: okRow, followup: { deliver: () => heldSlow.promise } },
      async (trigger, news, alerts) => {
        news.observe(movedToDone({ from: 'working', to: 'rest', transition: null }))
        await vi.advanceTimersByTimeAsync(20_000)
        expect(alerts).toEqual([])
        heldSlow.resolve(true)
        await trigger.awaitLimitSwitch(PANE_KEY, okRow.stateStartedAt)
        await Promise.resolve()
        expect(alerts).toEqual([])
      }
    )
  })
})
