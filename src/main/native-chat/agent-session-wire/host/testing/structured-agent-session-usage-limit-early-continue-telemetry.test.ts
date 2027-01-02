import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { AgentSessionStartFailure } from '../../startup/structured-agent-session-start-failure'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentSessionAccountHome } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { usageLimitAccountSources } from '../../../../runtime/agent-session/installation/usage-limit-account-usage'
import type * as telemetryClient from '../../../../telemetry/client'
import { validate } from '../../../../telemetry/validator'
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
import {
  RESET,
  reading,
  relaunchedChat
} from './structured-agent-session-usage-limit-relaunched-chat.test-fixture'

const tracked = vi.hoisted((): { event: string; props: Record<string, unknown> }[] => [])
vi.mock('../../../../telemetry/client', async (orig) => ({
  ...(await orig<typeof telemetryClient>()),
  track: (event: string, props: Record<string, unknown>) => tracked.push({ event, props })
}))

const earlyEvents = () =>
  tracked
    .filter(({ event }) => event === 'native_chat_early_continue')
    .map(({ props }) => {
      expect(validate('native_chat_early_continue', props).ok).toBe(true)
      return props
    })

const window = (usedPercent: number, resetsAt: number | null, windowMinutes = 300) => ({
  usedPercent,
  windowMinutes,
  resetsAt,
  resetDescription: null
})

afterEach(() => {
  tracked.length = 0
})

async function readyChat(
  options: NonNullable<Parameters<typeof createQueuedMessageTestRig>[0]>
): Promise<QueuedMessageTestRig> {
  const cur = await createQueuedMessageTestRig(options)
  onTestFinished(() => cur.dispose())
  await eventually(() =>
    expect(cur.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  await cur.store.setSessionTabVisibility(SESSION, true)
  return cur
}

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
    session: window(usedPercent, resetsAt, 300),
    weekly: window(usedPercent, weeklyReset, 10_080),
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
  const accountHome = (): AgentSessionAccountHome => ({
    variable: 'CLAUDE_CONFIG_DIR',
    path: '/fixture/claude'
  })
  for (const changed of duringSend) {
    tracked.length = 0
    let clock = NOW
    let currentReading: ProviderRateLimits = fresh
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
          account: { key: 'account-a', read: () => currentReading, refresh: () => false }
        })
      }
    })
    try {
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
        currentReading = changed
        return res
      }
      clock = NOW + 30_000
      await cur.host.usageLimitContinue.tick()
      const sent = (await journal.reads.pendingSubmissions()).find(
        ({ origin }) => origin === 'host'
      )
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
      expect(earlyEvents()).toEqual([
        { provider: 'claude', named: false, result: 'sent' },
        { provider: 'claude', named: false, result: 'refused' }
      ])
    } finally {
      await cur.dispose()
    }
  }
})

it('counts a date-only stop continued early once, including after an unsent pre-handover retry', async () => {
  const resetsAt = NOW + 24 * 60 * 60_000
  let clock = NOW
  let currentReading: ProviderRateLimits = {
    provider: 'codex',
    status: 'ok',
    updatedAt: NOW + 10_000,
    session: window(0, NOW + 2 * 60 * 60_000, 300),
    weekly: window(100, resetsAt, 10_080),
    error: null
  }
  const accountHome = (): AgentSessionAccountHome => ({
    variable: 'CODEX_HOME',
    path: '/fixture/codex'
  })
  const cur = await readyChat({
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
        account: {
          key: 'account-a',
          read: () => currentReading,
          refresh: () => false
        }
      })
    }
  })
  const { journal } = await cur.host.conversation(SESSION)
  const fence = () => cur.store.getRecord(SESSION)!.lease.runtimeFence
  await appendFailedTurn(
    journal,
    { fence: fence(), name: 'date-only-limit', at: NOW },
    agentSessionFailureFact('usageLimitReached', { usageLimit: { resetsAt } })
  )

  // At 100% weekly, nothing sends.
  clock = NOW + 30_000
  await cur.host.usageLimitContinue.tick()
  expect(await journal.reads.pendingSubmissions()).toEqual([])
  expect(earlyEvents()).toEqual([])

  // Below 100% sends once; if start fails before reaching the agent, the retry counts as the same try.
  await cur.host.serialize(SESSION, () =>
    cur.host.collaboratorsForTests().lifetime.stopAgent(SESSION, { cause: 'evict', resting: true })
  )
  cur.failNextStart(
    new AgentSessionStartFailure(
      new Error('transient start error'),
      'never',
      agentSessionFailureFact('providerStartFailed')
    )
  )
  currentReading = {
    ...currentReading,
    updatedAt: NOW + 40_000,
    weekly: window(60, resetsAt, 10_080)
  }
  clock = NOW + 60_000
  await cur.host.usageLimitContinue.tick()
  await eventually(async () =>
    expect(await journal.reads.usageLimitSweepCut()).toMatchObject({ retryUnsent: true })
  )
  expect(earlyEvents()).toEqual([{ provider: 'codex', named: false, result: 'sent' }])
  clock = NOW + 70_000
  await cur.host.usageLimitContinue.tick()
  const retriedSent = (await journal.reads.pendingSubmissions()).find(
    ({ origin }) => origin === 'host'
  )
  expect(retriedSent).toBeDefined()
  expect(earlyEvents()).toEqual([{ provider: 'codex', named: false, result: 'sent' }])

  const id = retriedSent!.clientMessageId
  await eventually(async () => expect((await cur.submission(id))?.handedOverAt).toBeDefined())
  await cur.settleAccepted(id, 'retried-early')
  await appendFailedTurn(
    journal,
    {
      fence: fence(),
      name: 'retried-refused',
      at: NOW + 85_000,
      userItemId: agentJournalSubmissionKey(id)
    },
    agentSessionFailureFact('usageLimitReached', { usageLimit: { resetsAt } })
  )
  clock = NOW + 90_000
  await cur.host.usageLimitContinue.tick()
  await cur.host.usageLimitContinue.tick()
  expect(earlyEvents()).toEqual([
    { provider: 'codex', named: false, result: 'sent' },
    { provider: 'codex', named: false, result: 'refused' }
  ])
})

it('does not count account switches or continues at the reset date', async () => {
  const switched = await relaunchedChat(RESET)
  await switched.rest()
  expect(await switched.pass(5_000, reading(0, NOW + 5_000))).toEqual([])
  expect(await switched.pass(20_000, reading(0, NOW + 20_000))).toHaveLength(1)
  expect(earlyEvents()).toEqual([])

  let atDateClock = NOW
  const atDateReading = reading(0, RESET + 10_000)
  const atDateHome = (): AgentSessionAccountHome => ({
    variable: 'CODEX_HOME',
    path: '/fixture/codex-at-date'
  })
  const atDate = await readyChat({
    now: () => atDateClock,
    restartable: true,
    acquiredAccountHome: atDateHome,
    hostDeps: { launchAccountHome: async () => atDateHome() },
    usageLimitAutoContinue: {
      isEnabled: () => true,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {},
      accountUsage: async () => ({
        scope: 'account-a',
        account: {
          key: 'account-a',
          read: () => atDateReading,
          refresh: () => false
        }
      })
    }
  })
  const atDateJournal = (await atDate.host.conversation(SESSION)).journal
  await appendUsageLimitedTurn(atDateJournal, {
    fence: atDate.store.getRecord(SESSION)!.lease.runtimeFence,
    resetsAt: RESET
  })
  atDateClock = RESET + 20_000
  await atDate.host.usageLimitContinue.tick()
  expect(
    (await atDateJournal.reads.pendingSubmissions()).filter(({ origin }) => origin === 'host')
  ).toHaveLength(1)
  expect(earlyEvents()).toEqual([])
})

it('does not count mail released after a manual switch', async () => {
  let mailClock = NOW
  let selected = 'a'
  let floor = 0
  let homePath = join(tmpdir(), 'orca-early-mail-fixture', 'a')
  const nextHome = join(tmpdir(), 'orca-early-mail-fixture', 'b')
  let readingSource: { home: string; provenance: string } | null = null
  let settings = {}
  let limits: ProviderRateLimits | null = null
  const mailHome = (): AgentSessionAccountHome => ({ variable: 'CODEX_HOME', path: homePath })
  const sources = usageLimitAccountSources({
    rateLimits: () => ({
      usageReadingAccount: () => (limits ? readingSource : null),
      usageReading: () => limits,
      requestUsageReading: () => true
    }),
    settings: () => settings,
    shellEnvironment: async () => ({}),
    shellEnvironmentRevision: () => 1,
    claudeLaunchEnv: () => ({}),
    processEnvironment: {}
  })
  const mailChat = await readyChat({
    now: () => mailClock,
    restartable: true,
    accountKey: () => selected,
    acquiredAccountHome: mailHome,
    attach: { accountHome: mailHome() },
    hostDeps: { launchAccountHome: async () => mailHome() },
    usageLimitAutoContinue: {
      isEnabled: () => true,
      isAutomaticAccountSwitchingOn: () => false,
      launchAccountId: () => selected,
      manualSwitchAt: () => floor,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {},
      ...sources
    }
  })
  const mailJournal = (await mailChat.host.conversation(SESSION)).journal
  const mailFence = () => mailChat.store.getRecord(SESSION)!.lease.runtimeFence
  await appendUsageLimitedTurn(mailJournal, { fence: mailFence(), resetsAt: NOW + 3_600_000 })
  const queued = await mailChat.send('check build', 'queue-if-active', {
    internal: true,
    from: {
      kind: 'agent',
      senders: [],
      orchestration: { message: 'mail-notice', mailbox: 'fixture', dispatchId: null, messages: [] }
    }
  }).result
  if (!queued.ok || !('queued' in queued.value)) {
    throw new Error('Expected mail to queue behind the limited turn')
  }
  const mailCard = queued.value.queued.messageId
  selected = 'b'
  homePath = nextHome
  floor = NOW + 1_000
  readingSource = { home: nextHome, provenance: 'fixture' }
  settings = {}
  const { lifetime } = mailChat.host.collaboratorsForTests()
  await mailChat.host.serialize(SESSION, () =>
    lifetime.stopAgent(SESSION, { cause: 'evict', resting: true })
  )
  mailClock = NOW + 1_000
  limits = reading(0, NOW + 1_000, NOW + 3_600_000)
  await mailChat.host.usageLimitContinue.tick()
  mailClock = NOW + 20_000
  limits = reading(0, NOW + 20_000, NOW + 3_600_000)
  await mailChat.host.usageLimitContinue.tick()
  await eventually(() =>
    expect(mailChat.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  await eventually(async () => expect(await mailJournal.reads.pendingSubmissions()).toEqual([]))
  mailClock = NOW + 30_000
  limits = reading(0, NOW + 30_000, NOW + 3_600_000)
  await mailChat.host.usageLimitContinue.tick()
  await eventually(async () =>
    expect((await mailChat.handoff(mailCard))?.handedOverAt).toBeDefined()
  )
  expect(
    (await mailJournal.reads.pendingSubmissions()).filter(
      ({ origin, queuedMessageId }) => origin === 'host' && !queuedMessageId
    )
  ).toEqual([])
  expect(earlyEvents()).toEqual([])
})
