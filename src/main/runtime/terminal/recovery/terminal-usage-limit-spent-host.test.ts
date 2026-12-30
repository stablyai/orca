import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE as CONTINUE_PROMPT } from '#shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
// @orca-isolated-worker -- Isolates installed Claude profile router, fake app paths, and AGY_HOST_SELECTION.
import { rmSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AGY_HOST_SELECTION } from '../../../antigravity/accounts/agy-account-selection'
import { installClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import * as agyFixture from '../../../providers/accounts/automatic-antigravity-account-switch.test-fixture'
import { activePatch, delayedDelivery } from './terminal-usage-limit-restart-cases.test-fixture'
import * as shellEnvironment from '../../agent-session/environment/structured-agent-shell-environment'
import type * as telemetryClient from '../../../telemetry/client'
import { movedToDone } from './terminal-usage-limit.test-fixture'
import { PANE } from '../../../agent-hooks/server/testing/server.test-fixtures'
import { createClaudeHookGate } from './terminal-usage-limit-gate.test-fixture'
import {
  setupSpentHost,
  SPENT_HOST_B_CD as B_CD,
  SPENT_HOST_HOUR as HOUR,
  SPENT_HOST_NOW as NOW
} from './terminal-usage-limit-spent-host.test-fixture'

const tracked = vi.hoisted((): { event: string; props: Record<string, unknown> }[] => [])
vi.mock('../../../telemetry/client', async (orig) => ({
  ...(await orig<typeof telemetryClient>()),
  track: (event: string, props: Record<string, unknown>) => tracked.push({ event, props })
}))

const MOVED = { outcome: 'moved', continued: true } as const
const tempDirs: string[] = []
const tick = () => new Promise<void>((r) => setImmediate(() => setImmediate(() => setImmediate(r))))
const setup = (o: Parameters<typeof setupSpentHost>[1]) => setupSpentHost(tempDirs, o)
beforeEach(() => {
  tracked.length = 0
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  installClaudeProfileRouter(undefined)
  agyFixture.stopAgyHarnessRateLimits()
  AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

it.each([
  ['claude', 'older', NOW - 500],
  ['codex', 'older', NOW - 500],
  ['claude', 'newer', NOW - 2000],
  ['codex', 'newer', NOW - 2000]
] as const)(
  'blocks a refilled %s account only for a %s terminal stop',
  async (provider, stop, at) => {
    const h = await setup({ provider, host: 'b', spent: [], accounts: ['a'] })
    const receipt = `renewed:${at}:v1:m:a:all:${NOW + 24 * HOUR}`
    h.setSettings({ automaticAccountSwitchHandledCuts: { [provider]: [receipt] } })
    await h.stop(0)
    expect(h.noteOffHostLimit).toHaveBeenCalled()
    const marks = h.settings().accountCooldowns?.[provider] ?? {}
    expect('v1:m:a:all' in marks).toBe(stop === 'newer')
  }
)

const staggerTwo = async (
  h: Awaited<ReturnType<typeof setup>>,
  gate: PromiseWithResolvers<void>
) => {
  const p1 = h.stop(0)
  await tick()
  const p2 = h.stop(1)
  await tick()
  gate.resolve()
  return Promise.all([p1, p2])
}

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
})

describe('terminal limit when host is already on a spent account', () => {
  it.each(['claude', 'codex', 'antigravity'] as const)(
    'reports cooldown room only for metered %s stops',
    async (provider) => {
      const h = await setup({ provider, spent: ['b', 'c'] })
      await h.stop()
      const attempt = tracked.findLast((e) => e.event === 'automatic_account_switch_attempt')?.props
      expect(attempt?.skip_reason).toBe('all-cooling-down')
      expect(attempt?.cooldown_room).toBe(provider === 'antigravity' ? undefined : 'other')
    }
  )

  it('concurrent and staggered stops move all terminals to C without cancelling each other', async () => {
    const sameTick = Promise.withResolvers<void>()
    const claude = await setup({
      provider: 'claude',
      order: ['a', 'b', 'c', 'd'],
      paneCount: 2,
      onSwitchStart: () => sameTick.promise
    })
    const pair = [claude.stop(0), claude.stop(1)]
    sameTick.resolve()
    expect(await Promise.all(pair)).toEqual([MOVED, MOVED])
    expect(claude.switchSpy).toHaveBeenCalledTimes(1)

    for (const provider of ['codex', 'antigravity'] as const) {
      const gate = Promise.withResolvers<void>()
      let hold = false
      const h = await setup({
        provider,
        order: ['a', 'b', 'c', 'd'],
        paneCount: 2,
        noReset: true,
        onSelect: () => {
          if (!hold) {
            return undefined
          }
          hold = false
          return gate.promise
        }
      })
      hold = true
      expect(await staggerTwo(h, gate)).toEqual([MOVED, MOVED])
      expect([h.paneAccount(0), h.paneAccount(1)]).toEqual(['c', 'c'])
    }
  })
})

it.each(['stop', 'tool work'])(
  'keeps the opened turn after foreign %s and consumes its own end once',
  async (event) => {
    const g = await createClaudeHookGate([PANE], { processless: true })
    try {
      await g.triggerQuotaOnA(PANE)
      await g.followupAndAccept(PANE)
      const expired = 'Login expired · Please run /login'
      const foreign = { oldProcess: true, promptId: '' }
      if (event === 'stop') {
        await g.stopAuth(PANE, expired, foreign)
      } else {
        for (const hook_event_name of ['PreToolUse', 'PostToolUse']) {
          await g.post(
            PANE,
            { hook_event_name, tool_name: 'Read', tool_input: {}, tool_use_id: 'late' },
            foreign
          )
        }
      }
      expect(g.moves).toEqual(['1:acc-b'])
      await g.stopAuth(PANE, expired)
      await g.stopAuth(PANE, expired)
      expect(g.moves).toEqual(['1:acc-b', '1:acc-c'])
    } finally {
      g.cleanup()
    }
  }
)

it.each(['normal end', 'new prompt', 'retired launch', 'restart'])(
  'drops a pending continuation on %s before a late sign-out',
  async (scenario) => {
    const g = await createClaudeHookGate()
    try {
      await g.triggerQuotaOnA(PANE)
      await g.followupAndAccept(PANE)
      if (scenario === 'normal end') {
        await g.post(PANE, { hook_event_name: 'Stop' })
      } else if (scenario === 'new prompt') {
        await g.post(PANE, { hook_event_name: 'UserPromptSubmit', prompt: 'my own work' })
      } else if (scenario === 'retired launch') {
        g.trigger.notePtyExited(g.panes.get(PANE)!.pty.ptyId)
      } else {
        g.trigger.clearPendingOnward()
      }
      expect(g.trigger['pendingOnwardByPane'].size).toBe(0)
      await g.stopAuth(PANE, 'Login expired · Please run /login')
      expect(g.moves).toEqual(['1:acc-b'])
    } finally {
      g.cleanup()
    }
  }
)

it.each([
  ['both refuse', 'b', 1, 'codex'],
  ['both refuse', 'b', 1, 'claude'],
  ['driving', 'a', 1, 'codex'],
  ['orchestration', 'a', 1, 'codex'],
  ['rejected', 'a', 1, 'codex'],
  ['early refusal', 'b', 1, 'codex'],
  ['b signs out', 'a', 1, 'codex'],
  ['b signs out', 'a', 1, 'claude'],
  ['fresh pane joins', 'b', 2, 'codex'],
  ['fresh pane joins', 'a', 3, 'codex'],
  ['fresh pane joins', 'a', 4, 'codex'],
  ['fresh pane joins', 'a', 6, 'codex'],
  ['host moved', 'a', 1, 'codex'],
  ['person picked', 'a', 1, 'codex']
] as const)(
  'keeps pane refusals local when %s (%s, %i panes, %s)',
  async (scenario, expected, count, provider) => {
    const signedOut = scenario === 'b signs out'
    const foreign = scenario === 'driving' || scenario === 'orchestration'
    const early = scenario === 'early refusal'
    const rejected = scenario === 'rejected'
    const delivery = foreign || rejected || early ? delayedDelivery() : undefined
    const extra = count > 3
    const moved = scenario === 'host moved' || scenario === 'person picked'
    let gate: PromiseWithResolvers<void> | undefined
    const h = await setup({
      provider,
      host: 'a',
      order: moved || extra ? ['a', 'b', 'c'] : ['a', 'b'],
      spent: [],
      noReset: true,
      room: true,
      resets: signedOut ? [NOW + 3 * HOUR] : undefined,
      paneCount: count,
      delivery,
      accounts: count === 2 ? ['a', 'b'] : extra ? ['c'] : undefined,
      onSwitchStart: () => gate?.promise
    })
    if (extra) {
      // The first pane has one more refusal, so the fresh pane has to wait twice.
      expect(await h.stop(0, -40)).toEqual(MOVED)
      h.setSettings({ accountCooldowns: { codex: { 'v1:m:c:all': B_CD } } })
    }
    const older = Array.from({ length: Math.max(1, count - 1) }, (_, i) => i)
    const stopOlder = (turn: number) => Promise.all(older.map((i) => h.stop(i, turn)))
    const first = stopOlder(0)
    if (delivery) {
      await delivery.started.promise
      expect(h.paneAccount()).toBe('b')
      if (foreign) {
        h.send(scenario)
      }
      if (early) {
        expect(await h.stop(0, 10)).toMatchObject({ outcome: 'unmoved' })
      }
      delivery.accepted.resolve(!rejected)
    }
    expect(await first).toEqual(older.map(() => ({ ...MOVED, continued: !rejected })))
    expect(h.paneAccount()).toBe('b')
    if (moved) {
      h.setSettings({
        ...activePatch('codex', 'a'),
        ...(scenario === 'person picked' && { automaticAccountSwitchFloors: { codex: NOW - 995 } })
      })
    }
    if (count > 1) {
      if (count > 2) {
        h.setSettings(activePatch('codex', 'a'))
        expect(await stopOlder(40)).toEqual(older.map(() => MOVED))
      }
      gate = Promise.withResolvers<void>()
      const pending = stopOlder(80)
      await tick()
      const fresh = h.stop(count - 1)
      await tick()
      gate.resolve()
      expect(await pending).toMatchObject(older.map(() => ({ outcome: 'unmoved' })))
      expect(await fresh).toEqual(MOVED)
      expect(h.paneAccount(count - 1)).toBe(count === 2 ? 'a' : 'b')
    } else if (!early) {
      if (signedOut || scenario === 'both refuse') {
        h.send('driving')
        h.send('orchestration')
      }
      if (signedOut || provider === 'claude') {
        h.setSettings({ accountCooldowns: {} })
      }
      const result = await h.stop(0, 10, signedOut)
      expect(result).toMatchObject(
        expected === 'a' ? { outcome: 'moved', continued: !rejected } : { outcome: 'unmoved' }
      )
      expect(h.hostAccount()).toBe(expected)
    }
    expect(h.paneAccount()).toBe(expected)
  }
)

function antigravityReading(updatedAt: number, end: number) {
  const session = {
    id: 'gemini-5h',
    name: 'Gemini · 5h',
    group: 'Gemini',
    usedPercent: 0,
    windowMinutes: 300,
    resetsAt: updatedAt + 5 * HOUR,
    resetDescription: null
  }
  const weekly = {
    id: 'gemini-weekly',
    name: 'Gemini · Weekly',
    group: 'Gemini',
    usedPercent: 64,
    windowMinutes: 10_080,
    resetsAt: end,
    resetDescription: null
  }
  return {
    provider: 'antigravity' as const,
    session,
    weekly,
    buckets: [session, weekly],
    updatedAt,
    error: null,
    status: 'ok' as const
  }
}

it('continues an Antigravity terminal once on A after an early quota return, including after reopen with old stop', async () => {
  vi.spyOn(shellEnvironment, 'hostShellEnvironmentRevision').mockReturnValue(0)
  const day = 24 * HOUR
  const end = NOW + 4 * day
  const refusedAt = NOW - 48 * HOUR
  const readingAt = NOW - 24 * HOUR
  const reading = antigravityReading(readingAt, end)

  const h1 = await setup({
    provider: 'antigravity',
    order: ['a', 'b'],
    host: 'b',
    spent: [],
    accounts: ['b'],
    agyReadings: { a: reading }
  })
  h1.noteOffHostLimit('a', end, NOW, 'gemini', { resetsAt: end }, refusedAt)
  const savedCd = h1.settings().accountCooldowns?.antigravity
  const savedFb = h1.settings().accountFallbackCooldowns?.antigravity
  expect(await h1.stop(0)).toEqual(MOVED)
  expect([h1.hostAccount(), h1.paneAccount(0)]).toEqual(['a', 'a'])
  expect(h1.switchSpy).toHaveBeenCalledTimes(1)

  const h2 = await setup({
    provider: 'antigravity',
    order: ['a', 'b'],
    host: 'b',
    spent: [],
    paneCount: 2,
    accounts: ['a', 'b'],
    startedAt: [refusedAt, NOW - 1000],
    resets: [end, end + day],
    extraCd: savedCd,
    extraFb: savedFb,
    agyReadings: { a: reading }
  })
  // Reopened terminal reports A's old stop with its old timestamp before B hits its limit.
  await h2.stop(0)
  expect(h2.noteOffHostLimit).toHaveBeenCalledWith(
    'a',
    end,
    NOW,
    'gemini',
    expect.objectContaining({ resetsAt: end }),
    refusedAt
  )
  expect(await h2.stop(1)).toEqual(MOVED)
  expect([h2.hostAccount(), h2.paneAccount(1)]).toEqual(['a', 'a'])
  expect(h2.switchSpy).toHaveBeenCalledTimes(1)
})

it('keeps burst Antigravity terminal refusals under 60 s blocked until a reading after 61 s, then re-blocks at 70 s', async () => {
  vi.spyOn(shellEnvironment, 'hostShellEnvironmentRevision').mockReturnValue(0)
  let now = NOW
  const setNow = (at: number) => {
    now = at
    vi.setSystemTime(at)
  }
  const end = NOW + 96 * HOUR
  const waitMsg = (ms: number) => {
    const s = Math.round(ms / 1000)
    return `Individual quota reached. Resets in ${Math.floor(s / 3600)}h${Math.floor((s % 3600) / 60)}m${s % 60}s.`
  }
  const h = await setup({
    provider: 'antigravity',
    order: ['a', 'b'],
    host: 'b',
    spent: [],
    paneCount: 6,
    accounts: ['a', 'a', 'a', 'b', 'a', 'b'],
    startedAt: [NOW, NOW, NOW, NOW, NOW, NOW],
    agyReadings: {},
    now: () => now
  })

  expect(await h.stop(0, 0, false, waitMsg(end - now))).toEqual(MOVED)
  const initialFb = h.settings().accountFallbackCooldowns?.antigravity?.['v1:m:a:a.gemini']
  expect(initialFb).toBeDefined()

  await h.setAgyReading('a', antigravityReading(NOW + 1, end))
  setNow(NOW + 2_000)
  const savesBefore2 = h.saves()
  expect(await h.stop(1, 2_000, false, waitMsg(end - now))).toEqual(MOVED)
  expect(h.saves()).toBe(savesBefore2)
  expect(h.settings().accountFallbackCooldowns?.antigravity?.['v1:m:a:a.gemini']).toBe(initialFb)
  expect(await h.stop(3, 2_000, false, waitMsg(8_000))).toMatchObject({ outcome: 'unmoved' })
  expect(h.hostAccount()).toBe('b')

  await h.setAgyReading('a', antigravityReading(NOW + 30_000, end))
  setNow(NOW + 59_000)
  const savesBefore59 = h.saves()
  expect(await h.stop(2, 59_000, false, waitMsg(end - now))).toEqual(MOVED)
  expect(h.saves()).toBe(savesBefore59)
  expect(h.settings().accountFallbackCooldowns?.antigravity?.['v1:m:a:a.gemini']).toBe(initialFb)
  expect(await h.stop(3, 59_000, false, waitMsg(2_000))).toMatchObject({ outcome: 'unmoved' })
  expect(h.hostAccount()).toBe('b')

  await h.setAgyReading('a', antigravityReading(NOW + 61_001, end))
  setNow(NOW + 62_000)
  expect(await h.stop(3, 62_000, false, waitMsg(6_000))).toEqual(MOVED)
  expect([h.hostAccount(), h.paneAccount(3)]).toEqual(['a', 'a'])

  setNow(NOW + 70_000)
  expect(await h.stop(4, 70_000, false, waitMsg(end - now))).toEqual(MOVED)
  expect([h.hostAccount(), h.paneAccount(4)]).toEqual(['b', 'b'])
  expect(h.settings().accountFallbackCooldowns?.antigravity?.['v1:m:a:a.gemini']).toBeGreaterThan(
    initialFb!
  )
  setNow(NOW + 71_000)
  expect(await h.stop(5, 71_000, false, waitMsg(end - now))).toMatchObject({ outcome: 'unmoved' })
  expect(h.hostAccount()).toBe('b')
})

it('remembers who refused when a title came before the resumed row and someone typed', async () => {
  const g = await createClaudeHookGate()
  try {
    await g.triggerQuotaOnA(PANE)
    g.clear(PANE)
    const title = { kind: 'seeded', phase: 'working', fromTitle: true } as const
    g.trigger.observe({ ...movedToDone(), ...title, paneKey: PANE })
    await g.followupAndAccept(PANE)
    g.type(PANE)
    await g.post(PANE, {
      hook_event_name: 'StopFailure',
      error: 'rate_limit',
      last_assistant_message: "You've hit your limit · resets 8pm (UTC)"
    })
    expect(g.refusedBefore).toEqual([[], ['acc-a']])
  } finally {
    g.cleanup()
  }
})

describe('Claude continuation ownership', () => {
  const LOGIN_EXPIRED = 'Login expired · Please run /login'
  it('never moves on a newer prompt before or after acceptance, even with identical words', async () => {
    for (const variant of ['person-before-ack', 'same-words-after-ack'] as const) {
      const g = await createClaudeHookGate()
      try {
        await g.triggerQuotaOnA(PANE)
        if (variant === 'person-before-ack') {
          await g.clearAndResume(PANE)
          await g.post(PANE, { hook_event_name: 'UserPromptSubmit', prompt: 'different work' })
          await g.accept(PANE, 0)
        } else {
          await g.followupAndAccept(PANE, 0)
          await g.post(PANE, { hook_event_name: 'UserPromptSubmit', prompt: CONTINUE_PROMPT })
        }
        await g.stopAuth(PANE, LOGIN_EXPIRED)
        expect(g.host()).toBe('acc-b')
        expect(g.moves).toEqual(['1:acc-b'])
      } finally {
        g.cleanup()
      }
    }
  })

  it.each(['other token', 'missing token', 'no tokens', 'other session'])(
    'ignores an unowned failure with %s',
    async (variant) => {
      const g = await createClaudeHookGate([PANE], {
        processless: true,
        tokenless: variant === 'no tokens',
        otherFailureSession: variant === 'other session'
      })
      try {
        await g.triggerQuotaOnA(PANE)
        await g.followupAndAccept(PANE)
        await g.stopAuth(PANE, LOGIN_EXPIRED, {
          oldProcess: variant !== 'other session',
          promptId: '',
          omitToken: variant === 'missing token'
        })
        expect(g.moves).toEqual(['1:acc-b'])
      } finally {
        g.cleanup()
      }
    }
  )
})

describe('Claude terminal follower onward refusals', () => {
  const claudeGroup = (
    order: readonly string[],
    paneCount = 2,
    extra: Partial<Parameters<typeof setup>[0]> = {}
  ) =>
    setup({
      provider: 'claude',
      host: 'a',
      order,
      spent: [],
      paneCount,
      accounts: Array.from({ length: paneCount }, () => 'a'),
      ...extra
    })

  it.each([
    ['two panes, leader first, sign-out', 2, [0, 1], true],
    ['two panes, follower first, sign-out', 2, [1, 0], true],
    ['two panes, follower first, no plan', 2, [1, 0], 'noSubscription'],
    ['three panes, leader first, sign-out', 3, [0, 1, 2], true],
    ['three panes, follower first, sign-out', 3, [2, 1, 0], true],
    ['three panes, follower first, no plan', 3, [1, 2, 0], 'noSubscription']
  ] as const)(
    'moves all group terminals to C once each with one switch and leaves unrelated pane untouched (%s)',
    async (_label, groupSize, refusalOrder, failure) => {
      const h = await claudeGroup(['a', 'b', 'c'], groupSize + 1, {
        accounts: [...Array.from({ length: groupSize }, () => 'a'), 'b']
      })
      for (let i = 0; i < groupSize; i++) {
        expect(await h.stop(i, 0)).toEqual(MOVED)
      }
      expect(h.hostAccount()).toBe('b')
      expect(h.switchSpy).toHaveBeenCalledTimes(1)
      for (const i of refusalOrder) {
        expect(await h.stop(i, 100, failure)).toEqual(MOVED)
      }
      // Unrelated pane started on B never had an accepted automatic move.
      expect(await h.stop(groupSize, 100, failure)).toBeNull()
      expect(h.hostAccount()).toBe('c')
      expect(h.switchSpy).toHaveBeenCalledTimes(2)
      for (let i = 0; i < groupSize; i++) {
        expect(h.paneAccount(i)).toBe('c')
      }
      expect(h.paneAccount(groupSize)).toBe('b')
      const onC = h.restarts.filter((r) => r.account === 'c')
      expect(onC).toHaveLength(groupSize)
      expect(new Set(onC.map((r) => r.sessionId))).toEqual(
        new Set(Array.from({ length: groupSize }, (_, i) => `sess-${i}`))
      )
    }
  )

  it.each([
    ['leader starts', [0, 1, 2]],
    ['follower starts', [1, 0, 2]]
  ] as const)('joins overlapping refusals on B with one switch (%s)', async (_label, order) => {
    let gate: PromiseWithResolvers<void> | undefined
    const h = await claudeGroup(['a', 'b', 'c'], 3, { onSwitchStart: () => gate?.promise })
    for (const i of [0, 1, 2]) {
      expect(await h.stop(i, 0)).toEqual(MOVED)
    }
    expect(h.switchSpy).toHaveBeenCalledTimes(1)
    gate = Promise.withResolvers<void>()
    const pending = order.map((i) => h.stop(i, 100, true))
    await tick()
    gate.resolve()
    expect(await Promise.all(pending)).toEqual([MOVED, MOVED, MOVED])
    expect(h.hostAccount()).toBe('c')
    expect(h.switchSpy).toHaveBeenCalledTimes(2)
    expect([h.paneAccount(0), h.paneAccount(1), h.paneAccount(2)]).toEqual(['c', 'c', 'c'])
  })

  it('moves a late follower straight to C without another switch', async () => {
    const h = await claudeGroup(['a', 'b', 'c'])
    expect(await h.stop(0, 0)).toEqual(MOVED)
    expect(await h.stop(1, 0)).toEqual(MOVED)
    expect(await h.stop(0, 100, true)).toEqual(MOVED)
    expect(h.hostAccount()).toBe('c')
    expect(h.switchSpy).toHaveBeenCalledTimes(2)
    expect(await h.stop(1, 300, true)).toEqual(MOVED)
    expect(h.hostAccount()).toBe('c')
    expect(h.switchSpy).toHaveBeenCalledTimes(2)
    expect([h.paneAccount(0), h.paneAccount(1)]).toEqual(['c', 'c'])
  })

  it.each(['terminals switch B->C', 'chat already switched B->C'] as const)(
    'continues terminals after a chat ran the initial switch (%s)',
    async (variant) => {
      const h = await claudeGroup(['a', 'b', 'c'], 2, { host: 'b', spent: ['a'] })
      h.setSettings({ automaticAccountSwitchHandledCuts: { claude: ['chat:sess-chat:1'] } })
      expect(await h.stop(0, 0)).toEqual(MOVED)
      expect(await h.stop(1, 0)).toEqual(MOVED)
      expect(h.switchSpy).toHaveBeenCalledTimes(0)
      if (variant === 'chat already switched B->C') {
        h.setSettings(activePatch('claude', 'c'))
      }
      expect(await h.stop(1, 100, true)).toEqual(MOVED)
      expect(await h.stop(0, 100, true)).toEqual(MOVED)
      expect(h.hostAccount()).toBe('c')
      expect(h.switchSpy).toHaveBeenCalledTimes(variant === 'terminals switch B->C' ? 1 : 0)
      expect([h.paneAccount(0), h.paneAccount(1)]).toEqual(['c', 'c'])
    }
  )

  it('searches again when the next account C is itself out of usage', async () => {
    const h = await claudeGroup(['a', 'b', 'c', 'd'])
    expect(await h.stop(0, 0)).toEqual(MOVED)
    expect(await h.stop(1, 0)).toEqual(MOVED)
    expect(await h.stop(1, 100, true)).toEqual(MOVED)
    expect([h.hostAccount(), h.paneAccount(1)]).toEqual(['c', 'c'])
    h.setSettings({
      accountCooldowns: {
        claude: { ...h.settings().accountCooldowns?.claude, 'v1:m:c:all': B_CD }
      }
    })
    expect(await h.stop(0, 200, true)).toEqual(MOVED)
    expect([h.hostAccount(), h.paneAccount(0)]).toEqual(['d', 'd'])
  })

  it.each(['kept B', 'picked C'] as const)(
    'respects a later manual account pick (%s)',
    async (variant) => {
      const h = await claudeGroup(['a', 'b', 'c'])
      expect(await h.stop(0, 0)).toEqual(MOVED)
      expect(await h.stop(1, 0)).toEqual(MOVED)
      h.setSettings({
        ...(variant === 'picked C' ? activePatch('claude', 'c') : {}),
        automaticAccountSwitchFloors: { claude: NOW - 500 }
      })
      expect(await h.stop(1, 100, true)).toEqual({ outcome: 'unmoved' })
      expect(await h.stop(0, 100, true)).toEqual({ outcome: 'unmoved' })
      expect(h.hostAccount()).toBe(variant === 'picked C' ? 'c' : 'b')
      expect([h.paneAccount(0), h.paneAccount(1)]).toEqual(['b', 'b'])
      expect(h.switchSpy).toHaveBeenCalledTimes(1)
    }
  )

  it('enforces the three-move onward limit even when leader and follower alternate', async () => {
    const h = await claudeGroup(['a', 'b', 'c', 'd', 'e', 'f'])
    expect(await h.stop(0, 0)).toEqual(MOVED)
    expect(await h.stop(1, 0)).toEqual(MOVED)
    // Hop 1: B -> C (pane 0 leads)
    expect(await h.stop(0, 100, true)).toEqual(MOVED)
    expect(await h.stop(1, 100, true)).toEqual(MOVED)
    // Hop 2: C -> D (pane 1 leads)
    expect(await h.stop(1, 200, true)).toEqual(MOVED)
    expect(await h.stop(0, 200, true)).toEqual(MOVED)
    // Hop 3: D -> E (pane 0 leads)
    expect(await h.stop(0, 300, true)).toEqual(MOVED)
    expect(await h.stop(1, 300, true)).toEqual(MOVED)
    expect(h.hostAccount()).toBe('e')
    expect(h.switchSpy).toHaveBeenCalledTimes(4)
    // Hop 4: E -> F is blocked by the 3-move onward cap for both panes.
    expect(await h.stop(1, 400, true)).toEqual({ outcome: 'unmoved' })
    expect(await h.stop(0, 400, true)).toEqual({ outcome: 'unmoved' })
    expect([h.hostAccount(), h.paneAccount(0), h.paneAccount(1)]).toEqual(['e', 'e', 'e'])
    expect(h.switchSpy).toHaveBeenCalledTimes(4)
  })

  it('keeps both panes on B when a person picks D while a follower-led switch is in flight', async () => {
    let gate: PromiseWithResolvers<void> | undefined
    const h = await claudeGroup(['a', 'b', 'c', 'd'], 2, { onSwitchStart: () => gate?.promise })
    expect(await h.stop(0, 0)).toEqual(MOVED)
    expect(await h.stop(1, 0)).toEqual(MOVED)
    gate = Promise.withResolvers<void>()
    const p1 = h.stop(1, 100, true)
    await tick()
    const p0 = h.stop(0, 100, true)
    await tick()
    h.setSettings({
      ...activePatch('claude', 'd'),
      automaticAccountSwitchFloors: { claude: NOW - 500 }
    })
    gate.resolve()
    expect(await Promise.all([p1, p0])).toEqual([{ outcome: 'unmoved' }, { outcome: 'unmoved' }])
    expect([h.hostAccount(), h.paneAccount(0), h.paneAccount(1)]).toEqual(['d', 'b', 'b'])
  })

  it('gives a fresh pane joining a third onward move its own three onward moves', async () => {
    let gate: PromiseWithResolvers<void> | undefined
    const h = await claudeGroup(['a', 'b', 'c', 'd', 'e', 'f'], 2, {
      accounts: ['a', 'd'],
      onSwitchStart: () => gate?.promise
    })
    expect(await h.stop(0, 0)).toEqual(MOVED)
    expect(await h.stop(0, 100, true)).toEqual(MOVED)
    expect(await h.stop(0, 200, true)).toEqual(MOVED)
    gate = Promise.withResolvers<void>()
    const p0 = h.stop(0, 300, true)
    await tick()
    const p1 = h.stop(1, 300)
    await tick()
    gate.resolve()
    expect(await Promise.all([p0, p1])).toEqual([MOVED, MOVED])
    expect([h.paneAccount(0), h.paneAccount(1)]).toEqual(['e', 'e'])
    expect(await h.stop(1, 400, true)).toEqual(MOVED)
    expect([h.hostAccount(), h.paneAccount(1)]).toEqual(['f', 'f'])
    expect(await h.stop(0, 400, true)).toEqual({ outcome: 'unmoved' })
    expect(h.paneAccount(0)).toBe('e')
  })

  it.each([true, 'noSubscription'] as const)(
    'stops staggered exhausted followers without repeating searches (%s)',
    async (failure) => {
      const h = await claudeGroup(['a', 'b'], 3)
      for (const i of [0, 1, 2]) {
        expect(await h.stop(i, 0)).toEqual(MOVED)
      }
      for (const i of [0, 1, 2]) {
        expect(await h.stop(i, 100, failure)).toEqual({ outcome: 'unmoved' })
      }
      expect(h.switchSpy).toHaveBeenCalledTimes(2)
      expect([h.paneAccount(0), h.paneAccount(1), h.paneAccount(2)]).toEqual(['b', 'b', 'b'])
      if (failure === true) {
        expect(
          (h.settings().automaticAccountSwitchHandledCuts?.claude ?? []).filter((id) =>
            id.endsWith(':stop')
          )
        ).toHaveLength(1)
      }
    }
  )

  it('searches again and records a new sign-out mark when B is signed in again before a later refusal', async () => {
    const h = await claudeGroup(['a', 'b'], 3)
    for (const i of [0, 1, 2]) {
      expect(await h.stop(i, 0)).toEqual(MOVED)
    }
    expect([await h.stop(0, 100, true), await h.stop(1, 100, true)]).toEqual([
      { outcome: 'unmoved' },
      { outcome: 'unmoved' }
    ])
    expect(h.switchSpy).toHaveBeenCalledTimes(2)
    const signOutOfB = () =>
      h.settings().claudeManagedAccounts?.find((a) => a.id === 'b')?.signedOutAt
    const reauthedAt = signOutOfB()! + 50
    h.setSettings({
      claudeManagedAccounts: h
        .settings()
        .claudeManagedAccounts?.map((a) =>
          a.id === 'b' ? { ...a, lastAuthenticatedAt: reauthedAt } : a
        )
    })
    expect(await h.stop(2, 200, true)).toEqual({ outcome: 'unmoved' })
    expect(h.switchSpy).toHaveBeenCalledTimes(3)
    expect(signOutOfB()).toBeGreaterThan(reauthedAt)
  })

  it.each(['sonnet first', 'fable first'] as const)(
    'follows only to an account with usage for each terminal model (%s)',
    async (order) => {
      const h = await claudeGroup(['a', 'b', 'c', 'd'], 2, {
        models: ['claude-fable-5', 'claude-sonnet-5'],
        extraCd: { 'v1:m:c:c.fableWeekly': B_CD }
      })
      expect(await h.stop(0, 0)).toEqual(MOVED)
      expect(await h.stop(1, 0)).toEqual(MOVED)
      if (order === 'sonnet first') {
        expect(await h.stop(1, 100, true)).toEqual(MOVED)
        expect(h.paneAccount(1)).toBe('c')
        expect(await h.stop(0, 100, true)).toEqual(MOVED)
        expect([h.paneAccount(0), h.paneAccount(1)]).toEqual(['d', 'c'])
      } else {
        expect(await h.stop(0, 100, true)).toEqual(MOVED)
        expect(await h.stop(1, 100, true)).toEqual(MOVED)
        expect([h.paneAccount(0), h.paneAccount(1)]).toEqual(['d', 'd'])
        expect(h.switchSpy).toHaveBeenCalledTimes(2)
      }
    }
  )

  it('reports each initiating pane own onward hop for terminal attempt telemetry including skips', async () => {
    const h = await claudeGroup(['a', 'b', 'c', 'd'])
    expect(await h.stop(0, 0)).toEqual(MOVED)
    expect(await h.stop(1, 0)).toEqual(MOVED)
    expect(await h.stop(0, 100, true)).toEqual(MOVED)
    expect(await h.stop(1, 100, true)).toEqual(MOVED)
    expect(await h.stop(1, 200, true)).toEqual(MOVED)
    expect(await h.stop(0, 200, true)).toEqual(MOVED)
    expect(await h.stop(0, 300, true)).toEqual({ outcome: 'unmoved' })
    const attempts = tracked
      .filter((e) => e.event === 'automatic_account_switch_attempt')
      .map((e) => ({ outcome: e.props.outcome, hop: e.props.hop, onward: e.props.onward }))
    const continued = tracked
      .filter((e) => e.event === 'automatic_account_switch_continued')
      .map((e) => e.props.hop)
    expect(attempts).toEqual([
      { outcome: 'moved', hop: 0, onward: false },
      { outcome: 'moved', hop: 1, onward: true },
      { outcome: 'moved', hop: 2, onward: true },
      { outcome: 'skipped', hop: 3, onward: true }
    ])
    expect(continued).toEqual([0, 0, 1, 1, 2, 2])
  })
})
