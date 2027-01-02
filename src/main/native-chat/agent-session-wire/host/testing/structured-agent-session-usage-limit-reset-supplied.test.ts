import { afterEach, expect, it } from 'vitest'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentSessionAccountHome } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { usageLimitStopOf } from '#shared/bots/core/bot-usage-limit-stop'
import {
  usageLimitContinueAtForCut,
  usageLimitContinueResetForCut
} from '#shared/native-chat/transcript/continuation/native-chat-usage-limit-auto-continue'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  appendFailedTurn,
  appendUsageLimitedTurn
} from './structured-agent-session-usage-limited-turn.test-fixture'
import { manualPickChat } from './structured-agent-session-usage-limit-manual-pick-chat.test-fixture'
import { reading } from './structured-agent-session-usage-limit-relaunched-chat.test-fixture'

const R = NOW + 60_000
const R2 = R + 60_000
let rig: QueuedMessageTestRig | undefined
afterEach(async () => rig?.dispose())

const w = (usedPercent: number, resetsAt: number | null, windowMinutes = 300) => ({
  usedPercent,
  windowMinutes,
  resetsAt,
  resetDescription: null
})
const cx = (
  updatedAt: number,
  x: Partial<Pick<ProviderRateLimits, 'session' | 'weekly' | 'extraUsage' | 'usageMetadata'>>
): ProviderRateLimits => ({
  provider: 'codex',
  session: null,
  weekly: null,
  updatedAt,
  error: null,
  status: 'ok',
  ...x
})

async function setupLimitedChat() {
  let clock = NOW
  let reading: ProviderRateLimits | null = null
  rig = await createQueuedMessageTestRig({
    now: () => clock,
    usageLimitAutoContinue: {
      isEnabled: () => true,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {},
      accountUsage: async () => ({
        scope: 'account-a',
        account: { key: 'account-a', read: () => reading, refresh: () => false }
      })
    }
  })
  const cur = rig
  await eventually(() =>
    expect(cur.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  await cur.store.setSessionTabVisibility(SESSION, true)
  const { journal } = await cur.host.conversation(SESSION)
  const fence = cur.store.getRecord(SESSION)!.lease.runtimeFence
  await appendUsageLimitedTurn(journal, { fence, resetsAt: R })
  return {
    rig: cur,
    tickAt: async (at: number, next?: ProviderRateLimits | null) => {
      clock = at
      if (next !== undefined) {
        reading = next
      }
      await cur.host.usageLimitContinue.tick()
    },
    pending: async () => (await cur.host.conversation(SESSION)).journal.reads.pendingSubmissions(),
    origins: async () =>
      (await (await cur.host.conversation(SESSION)).journal.reads.pendingSubmissions()).map(
        ({ origin }) => origin
      )
  }
}

it('continues once after a supplied reset time, not before, and stays once across repeat ticks and host restart', async () => {
  const ctx = await setupLimitedChat()
  await ctx.tickAt(R - 5_000)
  expect(await ctx.rig.host.readUsageLimitContinue(SESSION)).toMatchObject({
    state: 'scheduled',
    resetsAt: R
  })

  await ctx.tickAt(R + 19_000, cx(R + 19_000, { session: w(100, null) }))
  expect(await ctx.rig.host.readUsageLimitContinue(SESSION)).toBeUndefined()
  expect(await ctx.origins()).toEqual([])

  await ctx.tickAt(R + 30_000, cx(R + 30_000, { session: w(100, R2) }))
  expect(await ctx.rig.host.readUsageLimitContinue(SESSION)).toMatchObject({
    state: 'scheduled',
    continueAt: R2
  })

  for (const early of [R2 + 14_000, R2 + 134_000]) {
    await ctx.tickAt(early)
    expect(await ctx.origins()).toEqual([])
  }

  await ctx.tickAt(R2 + 136_000)
  const sent = await ctx.pending()
  expect(sent.map(({ origin }) => origin)).toEqual(['host'])

  await ctx.tickAt(R2 + 146_000)
  expect(await ctx.origins()).toEqual(['host'])
  await ctx.rig.settleAccepted(sent[0]!.clientMessageId, 'continued')

  await ctx.rig.crashRestartHostFromDisk()
  await ctx.rig.store.setSessionTabVisibility(SESSION, true)
  await ctx.tickAt(R2 + 156_000)
  expect(await ctx.origins()).toEqual([])
  const { journal } = await ctx.rig.host.conversation(SESSION)
  expect((await journal.reads.submission(sent[0]!.clientMessageId))?.dispatchState).toBe('accepted')
  expect(await journal.reads.usageLimitCut()).toBeNull()
})

const MINUTE = 60_000
const HOUR = 60 * MINUTE

it.each(['unreadable', 'spent briefly'] as const)(
  'continues once at a distant reset after picking an account that is %s',
  async (state) => {
    const { pickB, pass } = await manualPickChat({ reset: NOW + 48 * HOUR })
    await pickB(2_000)
    const first = state === 'unreadable' ? null : reading(100, NOW + 3_000, NOW + 30 * MINUTE)
    expect(await pass(3_000, first)).toEqual([])
    expect(await pass(25 * HOUR, null)).toEqual([])
    expect(await pass(47 * HOUR, null)).toEqual([])
    const sent = await pass(48 * HOUR + 3 * MINUTE, null)
    expect(sent).toHaveLength(1)
    expect(await pass(49 * HOUR, null)).toEqual(sent)
  }
)

it('continues once when the picked account has room after sleeping across a distant reset', async () => {
  const { pickB, pass } = await manualPickChat({ reset: NOW + 72 * HOUR, switchingOn: true })
  await pickB(2_000)
  const spent = reading(100, NOW + 3_000)
  spent.weekly!.resetsAt = null
  expect(await pass(3_000, spent)).toEqual([])
  expect(await pass(HOUR, spent)).toEqual([])
  const room = reading(0, NOW + 73 * HOUR, NOW + 100 * HOUR)
  await pass(73 * HOUR, room)
  const sent = await pass(73 * HOUR + 3 * MINUTE, room)
  expect(sent).toHaveLength(1)
  expect(await pass(74 * HOUR, room)).toEqual(sent)
})

it('continues once when only a requested reading reveals room after the original reset', async () => {
  const spent = (now: number) => {
    const limits = reading(100, now)
    limits.weekly!.resetsAt = null
    return limits
  }
  const { pickB, pass } = await manualPickChat({
    reset: NOW + 48 * HOUR,
    switchingOn: true,
    refresh: (now) => (now < NOW + 50 * HOUR ? spent(now) : reading(0, now, NOW + 100 * HOUR))
  })
  await pickB(2_000)
  expect(await pass(3_000, spent(NOW + 3_000))).toEqual([])
  expect(await pass(25 * HOUR)).toEqual([])
  expect(await pass(48 * HOUR)).toEqual([])
  expect(await pass(50 * HOUR)).toEqual([])
  const sent = await pass(50 * HOUR + 30 * MINUTE)
  expect(sent).toHaveLength(1)
  expect(await pass(51 * HOUR)).toEqual(sent)
})

it.each(['claude', 'codex'] as const)(
  'continues %s after switching to another account and back to a renewed account, while still waiting on the other account',
  async (provider) => {
    let clock = NOW
    let selected = 'a'
    let floor = 0
    const home = (): AgentSessionAccountHome => ({
      variable: provider === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME',
      path: `/fixture/${provider}/${selected}`
    })
    rig = await createQueuedMessageTestRig({
      now: () => clock,
      restartable: true,
      ...(provider === 'claude' ? { agent: 'claude' as const } : {}),
      accountKey: () => selected,
      acquiredAccountHome: home,
      attach: { accountHome: home() },
      hostDeps: { launchAccountHome: async () => home() },
      usageLimitAutoContinue: {
        isEnabled: () => true,
        isAutomaticAccountSwitchingOn: () => false,
        isWorkspaceAsleep: () => false,
        subscribe: () => () => {},
        manualSwitchAt: () => floor,
        automaticSwitchAdapters: new Map([
          [
            provider,
            {
              provider,
              label: provider,
              after: () => floor,
              idle: () => true,
              stateKey: () => selected,
              switch: async () => undefined,
              isRenewed: (account) => account === 'a'
            }
          ]
        ])
      }
    })
    const cur = rig
    await eventually(() =>
      expect(cur.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
    )
    await cur.store.setSessionTabVisibility(SESSION, true)
    const { journal } = await cur.host.conversation(SESSION)
    const fence = cur.store.getRecord(SESSION)!.lease.runtimeFence
    await appendUsageLimitedTurn(journal, { fence, resetsAt: NOW + HOUR })
    const origins = async () =>
      (await journal.reads.pendingSubmissions()).map(({ origin }) => origin)
    const tickAt = async (offset: number) => {
      clock = NOW + offset
      await cur.host.usageLimitContinue.tick()
    }

    selected = 'b'
    floor = NOW + 1_000
    await tickAt(1_000)
    await tickAt(30_000)
    expect(await origins()).toEqual([])

    selected = 'a'
    floor = NOW + 40_000
    await tickAt(40_000)
    await tickAt(60_000)
    expect(await origins()).toEqual(['host'])
    expect(cur.store.getRecord(SESSION)?.launchedAccount?.accountId).toBe('a')
  }
)

it('publishes the move of a limit that names no reset only while the new account has room', async () => {
  const { host, pickB, pass } = await manualPickChat({ reset: null, continueOn: false, read: true })
  const spent = reading(100, NOW + 20_000)
  const published = () => host.readStatusSummary(SESSION)?.usageLimitContinue
  await pickB(1_000, false)
  await pass(20_000, {
    ...spent,
    weekly: { ...spent.weekly!, resetsAt: null }
  })
  expect(published()).toBeUndefined()
  await pass(40_000, reading(0, NOW + 40_000))
  expect(published()).toMatchObject({ state: 'off', resetsAt: NOW + 20_000 })
  // A phone that knows no reset still learns when the chat can go on: once room was read.
  const { turnItemId } = published()!
  const resetsAt = usageLimitContinueResetForCut(published(), { turnItemId })
  expect(usageLimitContinueAtForCut(published(), { turnItemId, resetsAt })).toBe(NOW + 40_000)
})

it('publishes early room only when continue will not run, and keeps the date while scheduled or after two refusals', async () => {
  const resetsAt = NOW + 6 * 24 * HOUR
  const roomAt = (at: number) =>
    cx(at, { session: w(6, NOW + 3 * HOUR), weekly: w(6, resetsAt, 10_080) })
  const run = async (opts: { window?: 'weekly'; mode: 'off' | 'cancelled' | 'scheduled' }) => {
    let [clock, enabled] = [NOW, opts.mode !== 'off']
    let curReading: ProviderRateLimits | null = null
    const cur = await createQueuedMessageTestRig({
      now: () => clock,
      restartable: true,
      usageLimitAutoContinue: {
        isEnabled: () => enabled,
        isWorkspaceAsleep: () => false,
        subscribe: () => () => {},
        accountUsage: async () => ({
          scope: 'account-a',
          account: { key: 'account-a', read: () => curReading, refresh: () => false }
        })
      }
    })
    rig = cur
    await eventually(() =>
      expect(cur.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
    )
    await cur.store.setSessionTabVisibility(SESSION, true)
    const { journal } = await cur.host.conversation(SESSION)
    const fence = () => cur.store.getRecord(SESSION)!.lease.runtimeFence
    const usageLimit = opts.window ? { window: opts.window, resetsAt } : { resetsAt }
    await appendFailedTurn(
      journal,
      { fence: fence(), name: 'usage-limited', at: NOW },
      agentSessionFailureFact('usageLimitReached', { usageLimit })
    )
    const cut0 = (await journal.reads.usageLimitCut())!
    if (opts.mode === 'cancelled') {
      await cur.host.usageLimitContinue.cancel({
        sessionId: SESSION,
        turnItemId: cut0.turnItemId,
        resetsAt
      })
    }
    const tick = async (at: number, next: ProviderRateLimits) => {
      clock = at
      curReading = next
      await cur.host.usageLimitContinue.tick()
      return (await journal.reads.pendingSubmissions()).filter(({ origin }) => origin === 'host')
    }
    return {
      cur,
      journal,
      fence,
      cut0,
      usageLimit,
      tick,
      setEnabled: (v: boolean) => (enabled = v)
    }
  }

  for (const mode of ['off', 'cancelled'] as const) {
    for (const window of ['weekly', undefined] as const) {
      const { cur, cut0, tick } = await run({ window, mode })
      expect(await tick(NOW + 30_000, roomAt(NOW + 10_000))).toEqual([])
      const pub = await cur.host.readUsageLimitContinue(SESSION)
      expect(pub).toMatchObject({ state: mode, resetsAt, continueAt: NOW + 10_000 })
      expect(usageLimitContinueAtForCut(pub, { turnItemId: cut0.turnItemId, resetsAt })).toBe(
        NOW + 10_000
      )
      expect(usageLimitStopOf({ usageLimitContinue: pub }, NOW + 30_000)).toBeNull()
      await cur.dispose()
      rig = undefined
    }
  }

  for (const window of ['weekly', undefined] as const) {
    const { cur, journal, fence, cut0, usageLimit, tick, setEnabled } = await run({
      window,
      mode: 'scheduled'
    })
    // Scheduled (continuing on): keeps the stored date before grace fires.
    expect(await tick(NOW + 15_000, roomAt(NOW + 10_000))).toEqual([])
    const sched = await cur.host.readUsageLimitContinue(SESSION)
    expect(sched).toMatchObject({ state: 'scheduled', resetsAt })
    expect(sched?.continueAt).toBeUndefined()
    expect(usageLimitStopOf({ usageLimitContinue: sched }, NOW + 15_000)).toEqual({
      at: resetsAt,
      auto: true
    })
    if (window === undefined) {
      await cur.dispose()
      rig = undefined
      continue
    }
    // Two refused early tries: stays at the stored date in scheduled, cancelled, and off states.
    let t = NOW
    for (let i = 1; i <= 2; i++) {
      const sent = await tick(t + 30_000, roomAt(t + 10_000))
      expect(sent).toHaveLength(1)
      const id = sent[0]!.clientMessageId
      await eventually(async () => expect((await cur.submission(id))?.handedOverAt).toBeDefined())
      await cur.settleAccepted(id, `refused-${i}`)
      t += 45_000
      await appendFailedTurn(
        journal,
        { fence: fence(), name: `refused-${i}`, at: t, userItemId: agentJournalSubmissionKey(id) },
        agentSessionFailureFact('usageLimitReached', { usageLimit })
      )
    }
    const cut2 = (await journal.reads.usageLimitCut())!
    expect(await tick(t + 30_000, roomAt(t + 10_000))).toEqual([])
    const checkDateKept = async (state: 'scheduled' | 'cancelled' | 'off') => {
      const pub = await cur.host.readUsageLimitContinue(SESSION)
      expect(pub).toMatchObject({ state, resetsAt })
      expect(pub?.continueAt).toBeUndefined()
      expect(usageLimitContinueAtForCut(pub, { turnItemId: cut2.turnItemId, resetsAt })).toBe(
        resetsAt
      )
      expect(usageLimitStopOf({ usageLimitContinue: pub }, t + 30_000)).toEqual({
        at: resetsAt,
        auto: state === 'scheduled'
      })
    }
    await checkDateKept('scheduled')
    await cur.host.usageLimitContinue.cancel({
      sessionId: SESSION,
      turnItemId: cut2.turnItemId,
      resetsAt
    })
    await checkDateKept('cancelled')
    await cur.host.usageLimitContinue.resume({
      sessionId: SESSION,
      turnItemId: cut2.turnItemId,
      resetsAt
    })
    setEnabled(false)
    await checkDateKept('off')
    expect(cut0.turnItemId).not.toBe(cut2.turnItemId)
    await cur.dispose()
    rig = undefined
  }
}, 90_000)
