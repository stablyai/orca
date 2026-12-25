import { afterEach, expect, it } from 'vitest'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  accountHoldVerdict,
  accountHoldReadiness
} from '../../recovery/structured-agent-session-usage-limit-account-verdict'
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

const R = NOW + 60_000
const R2 = R + 60_000
const DAY = 24 * 60 * 60_000
let rig: QueuedMessageTestRig | undefined
afterEach(async () => rig?.dispose())

const w = (usedPercent: number, resetsAt: number | null, windowMinutes = 300) => ({
  usedPercent,
  windowMinutes,
  resetsAt,
  resetDescription: null
})
const w7 = (usedPercent: number, resetsAt: number | null) => w(usedPercent, resetsAt, 10_080)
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

it('keeps waiting while weekly stays spent without a reset next to a session with one, then continues once weekly resolves', async () => {
  const ctx = await setupLimitedChat()
  await ctx.tickAt(R + 19_000, cx(R + 19_000, { session: w(100, null), weekly: w7(100, null) }))
  await ctx.tickAt(R + 30_000, cx(R + 30_000, { session: w(100, R2), weekly: w7(100, null) }))
  expect(await ctx.rig.host.readUsageLimitContinue(SESSION)).toBeUndefined()

  await ctx.tickAt(R2 + 136_000)
  expect(await ctx.origins()).toEqual([])

  const wReset = R2 + 240_000
  await ctx.tickAt(
    R2 + 180_000,
    cx(R2 + 180_000, { session: w(10, R2 + 5 * 3_600_000), weekly: w7(100, wReset) })
  )
  expect(await ctx.rig.host.readUsageLimitContinue(SESSION)).toMatchObject({
    state: 'scheduled',
    continueAt: wReset
  })

  await ctx.tickAt(wReset + 136_000)
  expect(await ctx.origins()).toEqual(['host'])
})

it('recovers by +46s on a fresh room reading when weekly is absent, matching main', async () => {
  const ctx = await setupLimitedChat()
  await ctx.tickAt(R + 19_000, cx(R + 19_000, { session: w(100, R2), weekly: w7(100, null) }))
  expect(await ctx.rig.host.readUsageLimitContinue(SESSION)).toBeUndefined()
  expect(await ctx.origins()).toEqual([])

  await ctx.tickAt(R + 30_000, cx(R + 30_000, { session: w(10, R + 5 * 3_600_000) }))
  expect(await ctx.rig.host.readUsageLimitContinue(SESSION)).toMatchObject({
    state: 'scheduled',
    continueAt: R + 30_000
  })

  await ctx.tickAt(R + 46_000)
  expect(await ctx.origins()).toEqual(['host'])
})

it('keeps unknownReset on older, same-timestamp, or live-session readings and preserves pre-turn moved room gates', () => {
  const cut = { turnItemId: 't1', resetsAt: R, turnEndedAt: R - 60_000 }
  const ev = (
    hold: Parameters<typeof accountHoldVerdict>[0]['hold'],
    reading: ProviderRateLimits,
    opts: Partial<Parameters<typeof accountHoldVerdict>[0]> = {}
  ) => {
    const scope = {
      scope: 's',
      account: { key: 'a', read: () => reading, refresh: () => false }
    }
    const now = opts.now ?? R + 40_000
    const verdict = accountHoldVerdict({
      cut,
      movedCut: false,
      awaitingRoom: false,
      relaunched: false,
      scope,
      hold,
      demand: { provider: 'codex', scope: 'all' },
      now,
      roomAt: () => undefined,
      ...opts
    })
    return {
      verdict,
      ready:
        accountHoldReadiness({
          hold: verdict,
          record: hold,
          scope,
          now,
          notBefore: 0,
          movedFree: false
        }) === 'ready'
    }
  }

  // Older, same-timestamp, and live-session readings never clear an unknown reset.
  const hOrd = { cut: 't1' }
  const live = { source: 'live-session' as const }
  expect(ev(hOrd, cx(R + 30_000, { session: w(100, null) })).verdict.unknownReset).toBe(true)
  expect(ev(hOrd, cx(R + 20_000, { session: w(100, R2) })).verdict.unknownReset).toBe(true)
  expect(ev(hOrd, cx(R + 30_000, { session: w(100, R2) })).verdict.unknownReset).toBe(true)
  expect(
    ev(hOrd, cx(R + 40_000, { session: w(100, R2), usageMetadata: live })).verdict.unknownReset
  ).toBe(true)
  expect(ev(hOrd, cx(R + 40_000, { session: w(100, R2) })).verdict).toMatchObject({
    unknownReset: false,
    resetsAt: R2
  })

  // Pre-turn room and pre-turn overage do not release a moved chat.
  const hMovedRoom = { cut: 't1' }
  expect(
    ev(hMovedRoom, cx(R - 90_000, { weekly: w7(100, null) }), { movedCut: true, now: R + 140_000 })
      .verdict.unknownReset
  ).toBe(true)
  const movedPreTurnRoom = ev(hMovedRoom, cx(R - 80_000, { weekly: w7(20, R + DAY) }), {
    movedCut: true,
    now: R + 140_000
  })
  expect(movedPreTurnRoom.verdict.unknownReset).toBe(true)
  expect(movedPreTurnRoom.ready).toBe(false)
  const movedPreTurnOverage = ev(
    hMovedRoom,
    cx(R - 75_000, {
      weekly: w7(100, null),
      extraUsage: {
        enabled: true,
        disabledReason: null,
        resetsAt: null,
        unit: 'credits',
        balance: 10,
        unlimited: false
      }
    }),
    { movedCut: true, now: R + 140_000 }
  )
  expect(movedPreTurnOverage.verdict.unknownReset).toBe(true)
  expect(movedPreTurnOverage.ready).toBe(false)

  // Pre-turn finite control resolves moved and relaunched holds only for authoritative newer readings.
  for (const flags of [{ movedCut: true }, { relaunched: true }]) {
    const hLive = { cut: 't1' }
    expect(ev(hLive, cx(R - 90_000, { weekly: w7(100, null) }), flags).verdict.unknownReset).toBe(
      true
    )
    expect(
      ev(hLive, cx(R - 80_000, { weekly: w7(100, R2), usageMetadata: live }), flags).verdict
        .unknownReset
    ).toBe(true)

    const hFinite = { cut: 't1' }
    expect(ev(hFinite, cx(R - 90_000, { weekly: w7(100, null) }), flags).verdict.unknownReset).toBe(
      true
    )
    expect(ev(hFinite, cx(R - 80_000, { weekly: w7(100, R2) }), flags).verdict).toMatchObject({
      unknownReset: false,
      resetsAt: R2
    })
  }
})
