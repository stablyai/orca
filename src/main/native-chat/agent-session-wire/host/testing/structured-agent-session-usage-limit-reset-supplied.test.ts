import { afterEach, expect, it } from 'vitest'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { accountHoldVerdict } from '../../recovery/structured-agent-session-usage-limit-account-verdict'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  hostTestAttachParams,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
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

async function setupLimitedChats(extraIds: readonly string[] = []) {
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
  for (const id of extraIds) {
    const params = hostTestAttachParams(null, {
      envelope: {
        sessionId: id,
        clientOperationId: hostTestOperationId(),
        expectedRuntimeFence: null,
        payloadFingerprint: ''
      },
      location: { ...HOST_TEST_LOCATION, workspaceId: `workspace-${id}` },
      providerHandle: { kind: 'codex', threadId: `019fd532-7c11-7a90-b6de-${id}` }
    })
    expect(await cur.host.attach(QUEUED_RIG_CALLER, params)).toMatchObject({ ok: true })
  }
  const cuts = new Map<string, string>()
  for (const id of [SESSION, ...extraIds]) {
    await eventually(() =>
      expect(cur.host.collaboratorsForTests().sessions.get(id)?.child?.phase).toBe('ready')
    )
    await cur.store.setSessionTabVisibility(id, true)
    const { journal } = await cur.host.conversation(id)
    const fence = cur.store.getRecord(id)!.lease.runtimeFence
    await appendUsageLimitedTurn(journal, { fence, resetsAt: R })
    cuts.set(id, (await journal.reads.usageLimitCut())!.turnItemId)
  }
  return {
    rig: cur,
    cuts,
    tickAt: async (at: number, next?: ProviderRateLimits | null) => {
      clock = at
      if (next !== undefined) {
        reading = next
      }
      await cur.host.usageLimitContinue.tick()
    },
    pending: async (id = SESSION) =>
      (await cur.host.conversation(id)).journal.reads.pendingSubmissions(),
    origins: async (id = SESSION) =>
      (await (await cur.host.conversation(id)).journal.reads.pendingSubmissions()).map(
        ({ origin }) => origin
      )
  }
}

it('continues once after a supplied reset time, not before, and stays once across repeat ticks and host restart', async () => {
  const ctx = await setupLimitedChats()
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

it('keeps waiting while weekly stays unknown or omitted next to a resolved 5h window, then continues once weekly resolves', async () => {
  const ctx = await setupLimitedChats()
  const w7 = (u: number, r: number | null) => w(u, r, 10_080)
  await ctx.tickAt(R + 19_000, cx(R + 19_000, { session: w(100, null), weekly: w7(100, null) }))
  await ctx.tickAt(R + 30_000, cx(R + 30_000, { session: w(100, R2), weekly: w7(100, null) }))
  expect(await ctx.rig.host.readUsageLimitContinue(SESSION)).toBeUndefined()

  await ctx.tickAt(R2 + 136_000)
  expect(await ctx.origins()).toEqual([])

  // Omitting weekly while 5h shows room does not prove weekly recovered.
  await ctx.tickAt(R2 + 150_000, cx(R2 + 150_000, { session: w(10, R2 + 5 * 3_600_000) }))
  expect(await ctx.rig.host.readUsageLimitContinue(SESSION)).toBeUndefined()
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

it('continues two chats sharing the same account once the missing reset time arrives', async () => {
  const OTHER = 'chat-second'
  const ctx = await setupLimitedChats([OTHER])

  await ctx.tickAt(R + 19_000, cx(R + 19_000, { session: w(100, null) }))
  await ctx.tickAt(R + 30_000, cx(R + 30_000, { session: w(100, R2) }))
  for (const id of [SESSION, OTHER]) {
    expect(await ctx.rig.host.readUsageLimitContinue(id)).toMatchObject({
      state: 'scheduled',
      continueAt: R2
    })
  }

  await ctx.tickAt(R2 + 136_000)
  expect(await ctx.origins(SESSION)).toEqual(['host'])
  expect(await ctx.origins(OTHER)).toEqual(['host'])
})

it('lets a cancel and a newer user message win after the missing reset time is supplied', async () => {
  const MESSAGED = 'chat-messaged'
  const ctx = await setupLimitedChats([MESSAGED])

  await ctx.tickAt(R + 19_000, cx(R + 19_000, { session: w(100, null) }))
  await ctx.tickAt(R + 30_000, cx(R + 30_000, { session: w(100, R2) }))
  for (const id of [SESSION, MESSAGED]) {
    expect(await ctx.rig.host.readUsageLimitContinue(id)).toMatchObject({
      state: 'scheduled',
      continueAt: R2
    })
  }

  await ctx.rig.host.usageLimitContinue.cancel({
    sessionId: SESSION,
    turnItemId: ctx.cuts.get(SESSION)!,
    resetsAt: R
  })
  const sent = await ctx.rig.send('follow-up', undefined, { sessionId: MESSAGED }).result
  expect(sent).toMatchObject({ ok: true })

  await ctx.tickAt(R2 + 136_000)
  expect(await ctx.origins(SESSION)).toEqual([])
  expect(await ctx.origins(MESSAGED)).toEqual(['client'])
})

it('enforces stale, live-only, elapsed, overage, moved/relaunched, and stable bucket invariants', () => {
  const cut = { turnItemId: 't1', resetsAt: R, turnEndedAt: NOW }
  const ev = (
    hold: Parameters<typeof accountHoldVerdict>[0]['hold'],
    reading: ProviderRateLimits,
    opts: Partial<Parameters<typeof accountHoldVerdict>[0]> = {}
  ) =>
    accountHoldVerdict({
      cut,
      movedCut: false,
      awaitingRoom: false,
      relaunched: false,
      scope: { scope: 's', account: { key: 'a', read: () => reading, refresh: () => false } },
      hold,
      demand: { provider: 'codex', scope: 'all' },
      now: R + 30_000,
      roomAt: () => undefined,
      ...opts
    })

  // Stale, live-only, and elapsed-only room readings cannot clear unknown.
  const h1 = { cut: 't1' }
  const live = { source: 'live-session' as const }
  expect(ev(h1, cx(R + 19_000, { session: w(100, null) })).unknownReset).toBe(true)
  expect(ev(h1, cx(R + 19_000, { session: w(100, R2) })).unknownReset).toBe(true)
  expect(ev(h1, cx(R + 30_000, { session: w(100, R2), usageMetadata: live })).unknownReset).toBe(
    true
  )
  expect(ev(h1, cx(R + 30_000, { session: w(20, R + 25_000) })).unknownReset).toBe(true)

  // Already-elapsed supplied deadline resolves its own unknown and holds to that deadline, not room.
  const elapsed = cx(R + 30_000, { session: w(100, R2), weekly: w(20, R + DAY, 10_080) })
  expect(ev(h1, elapsed, { now: R2 + 40_000 })).toMatchObject({
    unknownReset: false,
    resetsAt: R2,
    awaitingReading: true
  })

  // Overage carries turns and clears unknown on a newer authoritative reading.
  const hOv = { cut: 't1' }
  const extraUsage = {
    enabled: true,
    disabledReason: null,
    resetsAt: null,
    unit: 'credits' as const,
    balance: 10,
    unlimited: false
  }
  expect(ev(hOv, cx(R + 19_000, { session: w(100, null) })).unknownReset).toBe(true)
  expect(ev(hOv, cx(R + 30_000, { session: w(100, null), extraUsage })).unknownReset).toBe(false)

  // Moved and relaunched cuts resolve earlier unknown readings once a newer finite reset arrives.
  for (const flags of [{ movedCut: true }, { relaunched: true }]) {
    const hm = { cut: 't1' }
    expect(ev(hm, cx(NOW - 10_000, { session: w(100, null) }), flags).unknownReset).toBe(true)
    expect(ev(hm, cx(NOW - 5_000, { session: w(100, R2) }), flags)).toMatchObject({
      unknownReset: false,
      resetsAt: R2
    })
  }

  // Antigravity buckets match by stable id even when bucket array order changes.
  const hAgy = { cut: 't1' }
  const demand = { provider: 'antigravity' as const, scope: 'gemini' as const }
  const agy = (updatedAt: number, buckets: ProviderRateLimits['buckets']): ProviderRateLimits => ({
    provider: 'antigravity',
    session: null,
    weekly: null,
    buckets,
    updatedAt,
    error: null,
    status: 'ok'
  })
  const b = (id: string, resetsAt: number | null, mins: number) => ({
    ...w(100, resetsAt, mins),
    id,
    name: id,
    group: 'Gemini'
  })
  const [u5, u7] = [b('gemini-5h', null, 300), b('gemini-weekly', null, 10_080)]
  const [f5, f7] = [b('gemini-5h', R2, 300), b('gemini-weekly', R2 + 60_000, 10_080)]
  expect(ev(hAgy, agy(R + 19_000, [u5, u7]), { demand }).unknownReset).toBe(true)
  expect(ev(hAgy, agy(R + 30_000, [u7, f5]), { demand })).toMatchObject({
    unknownReset: true,
    resetsAt: R2
  })
  expect(ev(hAgy, agy(R + 40_000, [f7, f5]), { demand })).toMatchObject({
    unknownReset: false,
    resetsAt: R2 + 60_000
  })
})
