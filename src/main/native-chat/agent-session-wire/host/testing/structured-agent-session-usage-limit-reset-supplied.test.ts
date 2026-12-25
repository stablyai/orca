import { afterEach, expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentJournalSubmissionKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type * as telemetryClient from '../../../../telemetry/client'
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

const tracked = vi.hoisted((): { event: string; props: Record<string, unknown> }[] => [])
vi.mock('../../../../telemetry/client', async (orig) => ({
  ...(await orig<typeof telemetryClient>()),
  track: (event: string, props: Record<string, unknown>) => tracked.push({ event, props })
}))

const R = NOW + 60_000
const R2 = R + 60_000
let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  tracked.length = 0
  await rig?.dispose()
})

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

it('counts early continue sent and refused when the usage reading changes during the send', async () => {
  const resetsAt = NOW + 2 * 60 * 60_000
  const weeklyReset = NOW + 24 * 60 * 60_000
  const claudeReading = (
    updatedAt: number,
    usedPercent: number,
    extra?: Partial<ProviderRateLimits>
  ): ProviderRateLimits => ({
    provider: 'claude',
    status: 'ok',
    updatedAt,
    session: w(usedPercent, resetsAt, 300),
    weekly: w(usedPercent, weeklyReset, 10_080),
    error: null,
    ...extra
  })
  const fresh = claudeReading(NOW + 10_000, 0)
  const duringSend: ProviderRateLimits[] = [
    claudeReading(NOW + 25_000, 1, { usageMetadata: { source: 'live-session' } }),
    claudeReading(NOW + 25_000, 100),
    {
      provider: 'claude',
      status: 'error',
      updatedAt: NOW + 25_000,
      session: null,
      weekly: null,
      error: 'err'
    }
  ]
  const accountHome = () => ({ variable: 'CLAUDE_CONFIG_DIR' as const, path: '/fixture/claude' })
  for (const changed of duringSend) {
    tracked.length = 0
    let clock = NOW
    let reading: ProviderRateLimits = fresh
    const cur = await createQueuedMessageTestRig({
      agent: 'claude',
      now: () => clock,
      restartable: true,
      acquiredAccountHome: accountHome,
      hostDeps: { launchAccountHome: async () => accountHome() },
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
    rig = cur
    await eventually(() =>
      expect(cur.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
    )
    await cur.store.setSessionTabVisibility(SESSION, true)
    const { journal } = await cur.host.conversation(SESSION)
    const fence = () => cur.store.getRecord(SESSION)!.lease.runtimeFence
    await appendFailedTurn(
      journal,
      { fence: fence(), name: 'usage-limited', at: NOW },
      agentSessionFailureFact('usageLimitReached', { usageLimit: { resetsAt } })
    )
    const origSend = cur.host.send.bind(cur.host)
    cur.host.send = async (...args) => {
      const res = await origSend(...args)
      reading = changed
      return res
    }
    clock = NOW + 30_000
    await cur.host.usageLimitContinue.tick()
    const sent = (await journal.reads.pendingSubmissions()).find(({ origin }) => origin === 'host')
    expect(sent).toBeDefined()
    const id = sent!.clientMessageId
    await eventually(async () => expect((await cur.submission(id))?.handedOverAt).toBeDefined())
    await cur.settleAccepted(id, 'early-try')
    await appendFailedTurn(
      journal,
      {
        fence: fence(),
        name: 'refused',
        at: NOW + 45_000,
        userItemId: agentJournalSubmissionKey(id)
      },
      agentSessionFailureFact('usageLimitReached', { usageLimit: { resetsAt } })
    )
    clock = NOW + 50_000
    await cur.host.usageLimitContinue.tick()
    expect(
      tracked.filter((e) => e.event === 'native_chat_early_continue').map((e) => e.props)
    ).toEqual([
      { provider: 'claude', named: false, result: 'sent' },
      { provider: 'claude', named: false, result: 'refused' }
    ])
    await cur.dispose()
    rig = undefined
  }
})
