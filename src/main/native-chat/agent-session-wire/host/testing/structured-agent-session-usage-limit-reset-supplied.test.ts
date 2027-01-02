import { afterEach, expect, it } from 'vitest'
import type { AgentSessionAccountHome } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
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
import { appendUsageLimitedTurn } from './structured-agent-session-usage-limited-turn.test-fixture'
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

const spentWithoutDate = (now: number) => {
  const limits = reading(100, now)
  limits.weekly!.resetsAt = null
  return limits
}

it.each([
  ['unreadable', 48 * HOUR, null, 48 * HOUR],
  [
    'full until before the first reset',
    48 * HOUR,
    reading(100, NOW + 3_000, NOW + HOUR),
    48 * HOUR
  ],
  [
    'full until after the first reset',
    48 * HOUR,
    reading(100, NOW + 3_000, NOW + 60 * HOUR),
    60 * HOUR
  ],
  ['full without a date', 48 * HOUR, spentWithoutDate(NOW + 3_000), undefined],
  ['unreadable, with no reset on the first', null, null, undefined]
] as const)(
  'never says a picked account can continue when it is %s',
  async (_name, reset, limits, autoIn) => {
    const chat = await manualPickChat({ reset: reset === null ? null : NOW + reset })
    await chat.pickB(2_000)
    await chat.pass(3_000, limits)
    const pick = {
      turnItemId: expect.any(String),
      account: 'b@example.com',
      ...(limits === null ? {} : { spent: true }),
      ...(autoIn === undefined ? {} : { autoAt: NOW + autoIn })
    }
    await eventually(() =>
      expect(chat.host.readStatusSummary(SESSION)?.usageLimitPick).toEqual(pick)
    )
    // The promised time is the time it sends, across a restart of the agent.
    if (autoIn !== undefined && limits === null) {
      await chat.rest()
      expect(await chat.pass(autoIn - MINUTE, null)).toEqual([])
      expect(await chat.pass(autoIn + 3 * MINUTE, null)).toHaveLength(1)
    }
  }
)

it('says nothing special once the picked account shows room', async () => {
  const chat = await manualPickChat({ reset: NOW + 48 * HOUR })
  await chat.pickB(2_000)
  await chat.pass(3_000, null)
  await eventually(() => expect(chat.host.readStatusSummary(SESSION)?.usageLimitPick).toBeDefined())
  await chat.pass(4_000, reading(10, NOW + 4_000, NOW + 90 * HOUR))
  await eventually(() =>
    expect(chat.host.readStatusSummary(SESSION)?.usageLimitPick).toBeUndefined()
  )
})

it.each(['turned off', 'cancelled'] as const)(
  'names no time for a picked account when automatic continue is %s',
  async (how) => {
    const chat = await manualPickChat({
      reset: NOW + 48 * HOUR,
      continueOn: how === 'cancelled'
    })
    await chat.pickB(2_000)
    await chat.pass(3_000, null)
    const shown = () => chat.host.readStatusSummary(SESSION)?.usageLimitPick
    await eventually(() => expect(shown()).toBeDefined())
    if (how === 'cancelled') {
      const { turnItemId } = shown()!
      await chat.host.usageLimitContinue.cancel({
        sessionId: SESSION,
        turnItemId,
        resetsAt: NOW + 48 * HOUR
      })
    }
    await eventually(() =>
      expect(shown()).toEqual({ turnItemId: expect.any(String), account: 'b@example.com' })
    )
  }
)

it('keeps a picked account ready when a later usage refresh fails or grows old, until it is spent', async () => {
  const chat = await manualPickChat({ reset: NOW + 48 * HOUR })
  await chat.pickB(2_000)
  const room = reading(10, NOW + 3_000, NOW + 90 * HOUR)
  const shown = () => chat.host.readStatusSummary(SESSION)?.usageLimitPick
  await chat.pass(3_000, room)
  await chat.pass(20_000, { ...room, status: 'error', error: 'failed' })
  expect(shown()).toBeUndefined()
  await chat.pass(40 * MINUTE, room)
  expect(shown()).toBeUndefined()
  await chat.pass(41 * MINUTE, reading(100, NOW + 41 * MINUTE, NOW + 90 * HOUR))
  await eventually(() => expect(shown()).toBeDefined())
})

it('goes back to the same planned time when automatic continue is turned on again', async () => {
  const chat = await manualPickChat({ reset: NOW + 48 * HOUR, switchingOn: true })
  await chat.pickB(2_000)
  await chat.pass(3_000, null)
  const shown = () => chat.host.readStatusSummary(SESSION)?.usageLimitPick
  await eventually(() => expect(shown()?.autoAt).toBe(NOW + 48 * HOUR))
  const cut = { sessionId: SESSION, turnItemId: shown()!.turnItemId, resetsAt: NOW + 48 * HOUR }
  await chat.host.usageLimitContinue.cancel(cut)
  await eventually(() => expect(shown()?.autoAt).toBeUndefined())
  await chat.host.usageLimitContinue.resume(cut)
  await eventually(() => expect(shown()?.autoAt).toBe(NOW + 48 * HOUR))
  expect(await chat.pass(HOUR, null)).toEqual([])
})

it.each(['leaving', 'unavailable'] as const)(
  'names no time for a picked account while its chat is %s',
  async (pause) => {
    const chat = await manualPickChat({ reset: NOW + 48 * HOUR })
    chat.host.deps.chatPaused = () => pause
    await chat.pickB(2_000)
    await chat.pass(3_000, null)
    await eventually(() =>
      expect(chat.host.readStatusSummary(SESSION)?.usageLimitPick).toEqual({
        turnItemId: expect.any(String),
        account: 'b@example.com'
      })
    )
  }
)
