import { afterEach, expect, it } from 'vitest'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  agentSessionFailureFact,
  providerDiagnostic
} from '../../../../../shared/agent-session/failures/agent-session-failure'
import {
  usageLimitFromBlockers,
  type AgentSessionUsageLimit
} from '../../../../../shared/agent-session/failures/agent-session-usage-limit'
import { agentJournalSubmissionKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  automaticAccountSwitchAfter,
  type AutomaticAccountSwitchSettings
} from '../../../../../shared/settings/host-owned-settings'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider
} from '../../../../providers/accounts/automatic-switch-adapter'
import { usageLimitAccountSources } from '../../../../runtime/agent-session/installation/usage-limit-account-usage'
import { accountHoldVerdict } from '../../recovery/structured-agent-session-usage-limit-account-verdict'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  eventually,
  type RigSendOptions
} from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendFailedTurn } from './structured-agent-session-usage-limited-turn.test-fixture'
import {
  completeContinue,
  LIMITED,
  publishedQueue,
  queuedGateActions
} from './structured-agent-session-usage-limit-relaunched-chat.test-fixture'

const HOUR_MS = 60 * 60_000
const CODEX_MODEL_LIMIT =
  "You've hit your usage limit for GPT-5.3-Codex-Spark. Switch to another model now, or try again at 3:05 PM."
let rig: QueuedMessageTestRig | undefined

afterEach(async () => {
  const current = rig
  rig = undefined
  await current?.dispose()
})

const sameAccountReading = (
  updatedAt: number,
  windows: Partial<Pick<ProviderRateLimits, 'session' | 'weekly' | 'monthly'>>,
  provider: 'claude' | 'codex' = 'codex'
): ProviderRateLimits => ({
  provider,
  session: null,
  weekly: null,
  updatedAt,
  error: null,
  status: 'ok',
  ...windows
})

const rateWindow = (usedPercent: number, resetsAt: number, windowMinutes: number) => ({
  usedPercent,
  windowMinutes,
  resetsAt,
  resetDescription: null
})

function taskBrief(dispatchId = 'dispatch'): RigSendOptions {
  return {
    internal: true,
    from: {
      kind: 'agent',
      senders: [],
      orchestration: { message: 'task', runId: 'run', taskId: 'task', dispatchId }
    }
  }
}

async function queuedBrief(current: QueuedMessageTestRig, dispatchId?: string): Promise<string> {
  const sent = await current.send('follow up', 'queue-if-active', taskBrief(dispatchId)).result
  if (!sent.ok || !('queued' in sent.value)) {
    throw new Error('Expected the brief to queue behind the limited request')
  }
  return sent.value.queued.messageId
}

async function sameAccountLimitedChat(opts: {
  provider?: 'claude' | 'codex'
  usageLimit: AgentSessionUsageLimit
  detail?: string
  settings?: AutomaticAccountSwitchSettings
  enabled?: () => boolean
  accountId?: string
  refreshedReading?: (at: number) => ProviderRateLimits
}) {
  const provider = opts.provider ?? 'codex'
  let clock = NOW
  const homePath = join(tmpdir(), 'orca-usage-fixture', `same-${provider}`)
  const readingSource = { home: homePath, provenance: 'fixture' }
  const settings: AutomaticAccountSwitchSettings = { ...opts.settings }
  const accountSettings = {}
  let limits: ProviderRateLimits | null = null
  const accountHome = () =>
    provider === 'claude'
      ? ({ variable: 'CLAUDE_CONFIG_DIR', path: homePath } as const)
      : ({ variable: 'CODEX_HOME', path: homePath } as const)
  const sources = usageLimitAccountSources({
    rateLimits: () => ({
      usageReadingAccount: () => (limits ? readingSource : null),
      usageReading: () => limits,
      requestUsageReading: () => {
        if (opts.refreshedReading) {
          limits = opts.refreshedReading(clock)
        }
        return true
      }
    }),
    settings: () => accountSettings,
    shellEnvironment: async () => ({}),
    shellEnvironmentRevision: () => 1,
    claudeLaunchEnv: () => ({}),
    processEnvironment: {}
  })
  const adapters = opts.settings
    ? new Map<AutomaticSwitchProvider, AutomaticSwitchAdapter>([
        [
          provider,
          {
            provider,
            label: provider === 'claude' ? 'Claude' : 'Codex',
            after: () => automaticAccountSwitchAfter(settings, provider),
            idle: () => true,
            stateKey: () => '',
            switch: async () => undefined
          }
        ]
      ])
    : undefined
  const current = await createQueuedMessageTestRig({
    ...(provider === 'claude' ? { agent: 'claude' as const } : {}),
    now: () => clock,
    restartable: true,
    acquiredAccountHome: accountHome,
    ...(opts.accountId ? { accountKey: () => opts.accountId! } : {}),
    hostDeps: { launchAccountHome: async () => accountHome() },
    usageLimitAutoContinue: {
      isEnabled: opts.enabled ?? (() => true),
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {},
      ...(opts.settings
        ? {
            isAutomaticAccountSwitchingOn: () => settings.automaticAccountSwitching === true,
            automaticSwitchAdapters: adapters
          }
        : {}),
      ...sources
    }
  })
  rig = current
  await eventually(() =>
    expect(current.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  await current.store.setSessionTabVisibility(SESSION, true)
  const journal = (await current.host.conversation(SESSION)).journal
  const fence = () => current.store.getRecord(SESSION)!.lease.runtimeFence
  await appendFailedTurn(
    journal,
    { fence: fence(), name: 'usage-limited', at: NOW },
    agentSessionFailureFact('usageLimitReached', {
      usageLimit: opts.usageLimit,
      ...(opts.detail ? { detail: providerDiagnostic(opts.detail, 'person') } : {})
    })
  )
  const pass = async (at: number, next: ProviderRateLimits | null = limits) => {
    clock = at
    limits = next
    await current.host.usageLimitContinue.tick()
    const j = (await current.host.conversation(SESSION)).journal
    return (await j.reads.pendingSubmissions()).filter(({ origin }) => origin === 'host')
  }
  return { current, fence, pass, actions: queuedGateActions(current, fence) }
}

it.each([
  {
    label: 'Claude date-only stop',
    provider: 'claude' as const,
    resetsAt: NOW + 2 * HOUR_MS,
    usageLimit: { resetsAt: NOW + 2 * HOUR_MS },
    blocked: [
      sameAccountReading(
        NOW + 10_000,
        {
          session: rateWindow(100, NOW + 2 * HOUR_MS, 300),
          weekly: rateWindow(0, NOW + 24 * HOUR_MS, 10_080)
        },
        'claude'
      ),
      sameAccountReading(
        NOW + 10_000,
        {
          session: rateWindow(0, NOW + 2 * HOUR_MS, 300),
          weekly: rateWindow(100, NOW + 24 * HOUR_MS, 10_080)
        },
        'claude'
      )
    ],
    recovered: sameAccountReading(
      NOW + 27_000,
      {
        session: rateWindow(0, NOW + 2 * HOUR_MS, 300),
        weekly: rateWindow(60, NOW + 24 * HOUR_MS, 10_080)
      },
      'claude'
    )
  },
  {
    label: 'Codex stop with two limits',
    provider: 'codex' as const,
    resetsAt: NOW + 24 * HOUR_MS,
    usageLimit: usageLimitFromBlockers([
      { provider: 'codex', scope: 'window', minutes: 300, resetsAt: NOW + 2 * HOUR_MS },
      { provider: 'codex', scope: 'window', minutes: 10_080, resetsAt: NOW + 24 * HOUR_MS }
    ])!,
    blocked: [
      sameAccountReading(NOW + 10_000, {
        session: rateWindow(100, NOW + 2 * HOUR_MS, 300),
        weekly: rateWindow(0, NOW + 24 * HOUR_MS, 10_080)
      }),
      sameAccountReading(NOW + 10_000, {
        session: rateWindow(0, NOW + 2 * HOUR_MS, 300),
        weekly: rateWindow(100, NOW + 24 * HOUR_MS, 10_080)
      })
    ],
    recovered: sameAccountReading(NOW + 27_000, {
      session: rateWindow(0, NOW + 2 * HOUR_MS, 300),
      weekly: rateWindow(60, NOW + 24 * HOUR_MS, 10_080)
    })
  }
])(
  'tries a $label twice early, holds queued sends and mail, stays held after two refusals across restart, then continues at the date',
  async ({ provider, resetsAt, usageLimit, blocked, recovered }) => {
    const { current, fence, pass, actions } = await sameAccountLimitedChat({
      provider,
      usageLimit
    })
    const queuedFirst = await actions.queue('first')
    const queuedSecond = await actions.queue('second')
    const mailCard = await actions.queue('agent mail', { mail: true })
    expect(await current.queuePause()).toBeNull()
    expect((await publishedQueue(current.host)).shown).toEqual([
      queuedFirst,
      queuedSecond,
      mailCard
    ])

    for (const sample of blocked) {
      expect(await pass(NOW + 26_000, sample)).toEqual([])
      expect(await actions.send(queuedFirst)).toBe(LIMITED)
      expect(await actions.sendAll()).toBe(LIMITED)
      expect(await actions.resume()).toBe(LIMITED)
    }
    // Fresh room during the grace wait still refuses queued sends and mail.
    expect(await pass(NOW + 37_000, recovered)).toEqual([])
    expect(await actions.send(queuedFirst)).toBe(LIMITED)
    expect(await actions.sendAll()).toBe(LIMITED)
    expect(await actions.resume()).toBe(LIMITED)
    expect(await current.handoff(mailCard)).toBeUndefined()

    const first = await pass(NOW + 43_000, recovered)
    expect(first).toHaveLength(1)
    const id = first[0]!.clientMessageId
    await eventually(async () => expect((await current.submission(id))?.handedOverAt).toBeDefined())
    expect(await current.handoff(queuedFirst)).toBeUndefined()
    expect(await current.handoff(mailCard)).toBeUndefined()
    await current.settleAccepted(id, 'early-try-1')
    const journal = (await current.host.conversation(SESSION)).journal
    await appendFailedTurn(
      journal,
      {
        fence: fence(),
        name: 'refused-early-try-1',
        at: NOW + 50_000,
        userItemId: agentJournalSubmissionKey(id)
      },
      agentSessionFailureFact('usageLimitReached', { usageLimit })
    )
    expect(await journal.reads.usageLimitCut()).toMatchObject({ chain: 1 })

    const secondReading = sameAccountReading(
      NOW + 60_000,
      {
        session: rateWindow(0, NOW + 2 * HOUR_MS, 300),
        weekly: rateWindow(60, NOW + 24 * HOUR_MS, 10_080)
      },
      provider
    )
    const secondTry = await pass(NOW + 80_000, secondReading)
    expect(secondTry).toHaveLength(1)
    const id2 = secondTry[0]!.clientMessageId
    await eventually(async () =>
      expect((await current.submission(id2))?.handedOverAt).toBeDefined()
    )
    await current.settleAccepted(id2, 'early-try-2')
    await appendFailedTurn(
      journal,
      {
        fence: fence(),
        name: 'refused-early-try-2',
        at: NOW + 90_000,
        userItemId: agentJournalSubmissionKey(id2)
      },
      agentSessionFailureFact('usageLimitReached', { usageLimit })
    )
    expect(await journal.reads.usageLimitCut()).toMatchObject({ chain: 2 })

    await current.crashRestartHostFromDisk()
    await current.store.setSessionTabVisibility(SESSION, true)
    const afterRefusal = sameAccountReading(
      NOW + 100_000,
      {
        session: rateWindow(0, NOW + 2 * HOUR_MS, 300),
        weekly: rateWindow(0, NOW + 24 * HOUR_MS, 10_080)
      },
      provider
    )
    expect(await pass(NOW + 120_000, afterRefusal)).toEqual([])
    expect(await actions.send(queuedFirst)).toBe(LIMITED)
    expect(await actions.sendAll()).toBe(LIMITED)
    expect(await actions.resume()).toBe(LIMITED)
    expect(await pass(resetsAt - 5_000, afterRefusal)).toEqual([])
    expect(await actions.send(queuedFirst)).toBe(LIMITED)
    expect(await current.handoff(queuedFirst)).toBeUndefined()
    expect(await current.handoff(mailCard)).toBeUndefined()

    const atDate = sameAccountReading(
      resetsAt + 5_000,
      {
        session: rateWindow(0, resetsAt + 5 * HOUR_MS, 300),
        weekly: rateWindow(0, resetsAt + 24 * HOUR_MS, 10_080)
      },
      provider
    )
    const third = await pass(resetsAt + 20_000, atDate)
    expect(third).toHaveLength(1)
  }
)

it.each([
  ['Codex date-only stop', 'codex', NOW + 72 * HOUR_MS, { resetsAt: NOW + 72 * HOUR_MS }],
  [
    'Codex 300-minute stop',
    'codex',
    NOW + 72 * HOUR_MS,
    usageLimitFromBlockers([
      { provider: 'codex', scope: 'window', minutes: 300, resetsAt: NOW + 72 * HOUR_MS }
    ])!
  ],
  [
    'Codex older session stop',
    'codex',
    NOW + 72 * HOUR_MS,
    { window: 'session' as const, resetsAt: NOW + 72 * HOUR_MS }
  ],
  ['Claude short date-only stop', 'claude', NOW + 2 * HOUR_MS, { resetsAt: NOW + 2 * HOUR_MS }]
] as const)(
  'tries a %s twice early on a weekly-only reading, ignores stale/100 percent readings, and stays held after two refusals across restart',
  async (_label, provider, resetsAt, usageLimit) => {
    const weeklyOnly = (at: number, used: number, reset = NOW + 7 * 24 * HOUR_MS) =>
      sameAccountReading(at, { weekly: rateWindow(used, reset, 10_080) }, provider)
    const { current, fence, pass, actions } = await sameAccountLimitedChat({ provider, usageLimit })
    const queuedFirst = await actions.queue('first')
    await actions.queue('second')

    // A reading from before the stop and a 100% reading do nothing.
    expect(await pass(NOW + 26_000, weeklyOnly(NOW - 1_000, 1))).toEqual([])
    expect(await pass(NOW + 26_000, weeklyOnly(NOW + 10_000, 100))).toEqual([])
    expect(await actions.send(queuedFirst)).toBe(LIMITED)

    const recovered = weeklyOnly(NOW + 27_000, 60)
    expect(await pass(NOW + 37_000, recovered)).toEqual([])
    const first = await pass(NOW + 43_000, recovered)
    expect(first).toHaveLength(1)
    const id = first[0]!.clientMessageId
    await eventually(async () => expect((await current.submission(id))?.handedOverAt).toBeDefined())
    expect(await current.handoff(queuedFirst)).toBeUndefined()

    await current.settleAccepted(id, 'early-try-1')
    const journal = (await current.host.conversation(SESSION)).journal
    await appendFailedTurn(
      journal,
      {
        fence: fence(),
        name: 'refused-early-try-1',
        at: NOW + 50_000,
        userItemId: agentJournalSubmissionKey(id)
      },
      agentSessionFailureFact('usageLimitReached', { usageLimit })
    )
    expect(await journal.reads.usageLimitCut()).toMatchObject({ chain: 1 })

    const second = await pass(NOW + 80_000, weeklyOnly(NOW + 60_000, 60))
    expect(second).toHaveLength(1)
    const id2 = second[0]!.clientMessageId
    await eventually(async () =>
      expect((await current.submission(id2))?.handedOverAt).toBeDefined()
    )
    await current.settleAccepted(id2, 'early-try-2')
    await appendFailedTurn(
      journal,
      {
        fence: fence(),
        name: 'refused-early-try-2',
        at: NOW + 90_000,
        userItemId: agentJournalSubmissionKey(id2)
      },
      agentSessionFailureFact('usageLimitReached', { usageLimit })
    )
    expect(await journal.reads.usageLimitCut()).toMatchObject({ chain: 2 })

    await current.crashRestartHostFromDisk()
    await current.store.setSessionTabVisibility(SESSION, true)
    for (const offset of [100_000, 130_000, 160_000]) {
      expect(await pass(NOW + offset + 20_000, weeklyOnly(NOW + offset, 1))).toEqual([])
      expect(await actions.send(queuedFirst)).toBe(LIMITED)
    }
    expect(await current.handoff(queuedFirst)).toBeUndefined()
    expect(
      await pass(resetsAt + 20_000, weeklyOnly(resetsAt + 5_000, 1, resetsAt + 7 * 24 * HOUR_MS))
    ).toHaveLength(1)
  }
)

it('holds waiting messages until a Codex weekly-only early try succeeds, then hands over only the first', async () => {
  const resetsAt = NOW + 72 * HOUR_MS
  const usageLimit = usageLimitFromBlockers([
    { provider: 'codex', scope: 'window', minutes: 300, resetsAt }
  ])!
  const { current, fence, pass, actions } = await sameAccountLimitedChat({ usageLimit })
  const [firstCard, secondCard] = [await actions.queue('first'), await actions.queue('second')]
  const recovered = sameAccountReading(NOW + 27_000, {
    weekly: rateWindow(1, NOW + 7 * 24 * HOUR_MS, 10_080)
  })
  expect(await pass(NOW + 37_000, recovered)).toEqual([])
  const sent = await pass(NOW + 43_000, recovered)
  expect(sent).toHaveLength(1)
  const id = sent[0]!.clientMessageId
  await eventually(async () => expect((await current.submission(id))?.handedOverAt).toBeDefined())
  expect(await current.handoff(firstCard)).toBeUndefined()
  expect(await current.handoff(secondCard)).toBeUndefined()

  const journal = (await current.host.conversation(SESSION)).journal
  await completeContinue({ current, journal, fence }, id, NOW + 45_000)
  await eventually(async () =>
    expect((await current.handoff(firstCard))?.handedOverAt).toBeDefined()
  )
  expect(await current.handoff(secondCard)).toBeUndefined()
})

it('skips early try for unmetered model, credit, and Codex per-model stops', async () => {
  const resetsAt = NOW + 2 * HOUR_MS
  const freshRoom = (provider: 'claude' | 'codex') =>
    sameAccountReading(
      NOW + 10_000,
      {
        session: rateWindow(0, resetsAt, 300),
        weekly: rateWindow(30, NOW + 24 * HOUR_MS, 10_080)
      },
      provider
    )
  const cases: {
    label: string
    provider: 'claude' | 'codex'
    usageLimit: AgentSessionUsageLimit
    detail?: string
    sample?: ProviderRateLimits
  }[] = [
    { label: 'credits', provider: 'claude', usageLimit: { window: 'credits', resetsAt } },
    { label: 'weeklyModel', provider: 'claude', usageLimit: { window: 'weeklyModel', resetsAt } },
    {
      label: '5h + ordinaryWeekly',
      provider: 'claude',
      usageLimit: usageLimitFromBlockers([
        { provider: 'claude', scope: '5h', resetsAt },
        { provider: 'claude', scope: 'ordinaryWeekly', resetsAt: NOW + 24 * HOUR_MS }
      ])!
    },
    {
      label: 'codex model-limit',
      provider: 'codex',
      usageLimit: { resetsAt },
      detail: CODEX_MODEL_LIMIT
    },
    {
      label: 'codex model-limit weekly-only',
      provider: 'codex',
      usageLimit: { resetsAt: NOW + 72 * HOUR_MS },
      detail: CODEX_MODEL_LIMIT,
      sample: sameAccountReading(
        NOW + 10_000,
        { weekly: rateWindow(1, NOW + 7 * 24 * HOUR_MS, 10_080) },
        'codex'
      )
    }
  ]
  const unexpected: string[] = []
  for (const c of cases) {
    const chat = await sameAccountLimitedChat(c)
    if ((await chat.pass(NOW + 30_000, c.sample ?? freshRoom(c.provider))).length > 0) {
      unexpected.push(c.label)
    }
    await chat.current.dispose()
    rig = undefined
  }
  expect(unexpected).toEqual([])
  // A Codex stop with a real metered window follows that meter even with model-limit text.
  const metered = await sameAccountLimitedChat({
    usageLimit: usageLimitFromBlockers([
      { provider: 'codex', scope: 'window', minutes: 10_080, resetsAt: NOW + 24 * HOUR_MS }
    ])!,
    detail: CODEX_MODEL_LIMIT
  })
  expect(await metered.pass(NOW + 30_000, freshRoom('codex'))).toHaveLength(1)
  await metered.current.dispose()
  rig = undefined
  // A stop predating a manual pick still tries early on the picked account.
  const prePick = await sameAccountLimitedChat({
    provider: 'claude',
    usageLimit: { resetsAt },
    settings: { automaticAccountSwitching: true, automaticAccountSwitchFloors: { claude: NOW + 1 } }
  })
  expect(await prePick.pass(NOW + 30_000, freshRoom('claude'))).toHaveLength(1)
})

async function codexRefusalChat(refreshedReset?: number) {
  const firstReset = NOW + 2 * HOUR_MS
  const named = (resetsAt: number) =>
    usageLimitFromBlockers([{ provider: 'codex', scope: 'window', minutes: 300, resetsAt }])!
  const room = (at: number, resetsAt: number, session = 0) =>
    sameAccountReading(at, {
      session: rateWindow(session, resetsAt, 300),
      weekly: rateWindow(0, NOW + 7 * 24 * HOUR_MS, 10_080)
    })
  const { current, fence, pass, actions } = await sameAccountLimitedChat({
    accountId: 'account',
    refreshedReading: refreshedReset ? (at) => room(at, refreshedReset) : undefined,
    usageLimit: named(firstReset)
  })
  const journal = (await current.host.conversation(SESSION)).journal
  const refuse = async (
    sent: { clientMessageId: string }[],
    chain: number,
    at: number,
    usageLimit: AgentSessionUsageLimit
  ) => {
    expect(sent, `continue ${chain}`).toHaveLength(1)
    const id = sent[0]!.clientMessageId
    await eventually(async () => expect((await current.submission(id))?.handedOverAt).toBeDefined())
    await current.settleAccepted(id, `continue-${chain}`)
    await appendFailedTurn(
      journal,
      {
        fence: fence(),
        name: `refused-${chain}`,
        at,
        userItemId: agentJournalSubmissionKey(id)
      },
      agentSessionFailureFact('usageLimitReached', { usageLimit })
    )
    expect(await journal.reads.usageLimitCut()).toMatchObject({ chain })
  }
  return { current, journal, fence, pass, actions, firstReset, named, room, refuse }
}

it('retries a Codex refusal that lost its window once, and keeps the other tries for later resets', async () => {
  const { firstReset, named, room, pass, refuse } = await codexRefusalChat()
  const dateOnly = { resetsAt: firstReset + 60_000 }
  let at = NOW
  for (const chain of [1, 2]) {
    expect(await pass(at + 30_000, room(at + 10_000, firstReset, 100))).toEqual([])
    const sent = await pass(at + 60_000, room(at + 40_000, firstReset))
    at += 70_000
    await refuse(sent, chain, at, dateOnly)
    // The reading that released this try is older than its refusal.
    expect(await pass(at + 20_000, room(at - 30_000, firstReset))).toEqual([])
  }
  expect(await pass(at + 60_000, room(at + 40_000, firstReset))).toEqual([])

  let reset = dateOnly.resetsAt
  for (const chain of [3, 4, 5]) {
    const next = reset + 5 * HOUR_MS
    const sent = await pass(reset + 20_000, room(reset + 5_000, next))
    await refuse(sent, chain, next - HOUR_MS, named(next))
    reset = next
  }
})

it('rechecks the account behind queued worker mail when a retry races quota propagation', async () => {
  const reset = NOW + 7 * HOUR_MS
  const { current, journal, fence, pass, actions, firstReset, room, refuse } =
    await codexRefusalChat(reset)
  const stale = room(NOW + 40_000, reset)
  const first = await pass(NOW + 60_000, stale)
  await refuse(first, 1, NOW + 70_000, { resetsAt: firstReset })
  const pending = await actions.queue('resume after reset', { mail: true })
  expect(await pass(NOW + 90_000)).toEqual([])
  expect(await pass(NOW + 190_000)).toEqual([])
  expect(await current.handoff(pending)).toBeUndefined()
  const resumed = await pass(NOW + 220_000)
  expect(resumed).toHaveLength(1)
  const id = resumed[0]!.clientMessageId
  await eventually(async () => expect((await current.submission(id))?.handedOverAt).toBeDefined())
  expect(await current.handoff(pending)).toBeUndefined()
  await completeContinue({ current, journal, fence }, id, NOW + 225_000)
  await eventually(async () => expect((await current.handoff(pending))?.handedOverAt).toBeDefined())
})

it('counts earlier refusals in the same block only for the same account before reset', () => {
  const resetsAt = NOW + 2 * HOUR_MS
  const verdict = (
    refused: NonNullable<Parameters<typeof accountHoldVerdict>[0]['cut']['refused']>,
    weekly = 0,
    accountId = 'a'
  ) =>
    accountHoldVerdict({
      cut: {
        turnItemId: 't3',
        chain: refused.length,
        turnEndedAt: NOW,
        resetsAt,
        launchAccount: { fence: 1, accountHome: { variable: 'CODEX_HOME', path: '/a' }, accountId },
        refused
      },
      movedCut: false,
      awaitingRoom: false,
      relaunched: false,
      scope: {
        scope: 's',
        account: {
          key: 'a',
          read: () =>
            sameAccountReading(NOW + 20_000, {
              session: rateWindow(0, resetsAt, 300),
              weekly: rateWindow(weekly, resetsAt, 10_080)
            }),
          refresh: () => false
        }
      },
      hold: { cut: 't3' },
      demand: { provider: 'codex', scope: 'all' },
      now: NOW + 40_000,
      roomAt: () => undefined
    }).resetsAt
  // One earlier refusal in this block allows a second early try.
  expect(verdict([{ id: 'a', turnEndedAt: NOW - 60_000, resetsAt }])).toBe(NOW + 20_000)
  // Two earlier refusals in this block wait for the date.
  expect(
    verdict([
      { id: 'a', turnEndedAt: NOW - 60_000, resetsAt },
      { id: 'a', turnEndedAt: NOW - 120_000, resetsAt }
    ])
  ).toBe(resetsAt)
  // Refusals on another account or from an already-reset block do not count against this block.
  expect(
    verdict(
      [
        { id: 'a', turnEndedAt: NOW - 60_000, resetsAt },
        { id: 'a', turnEndedAt: NOW - 120_000, resetsAt }
      ],
      0,
      'b'
    )
  ).toBe(NOW + 20_000)
  expect(
    verdict([
      { id: 'a', turnEndedAt: NOW - 60_000, resetsAt: NOW - 1_000 },
      { id: 'a', turnEndedAt: NOW - 120_000, resetsAt: NOW - 1_000 }
    ])
  ).toBe(NOW + 20_000)
  expect(verdict([{ id: 'a', turnEndedAt: NOW - 60_000, resetsAt }], 100)).toBe(resetsAt)
})

it('treats an empty blockers list as a date-only stop and requires below 100 percent', () => {
  const resetsAt = NOW + 2 * HOUR_MS
  const verdict = (
    provider: 'claude' | 'codex',
    usedPercent: number,
    cutExtra: Partial<AgentSessionUsageLimit> = { blockers: [] },
    weeklyOnly = false
  ) =>
    accountHoldVerdict({
      cut: { turnItemId: 't1', chain: 0, turnEndedAt: NOW, ...cutExtra, resetsAt },
      movedCut: false,
      awaitingRoom: false,
      relaunched: false,
      scope: {
        scope: 's',
        account: {
          key: 'a',
          read: () =>
            sameAccountReading(
              NOW + 20_000,
              {
                ...(!weeklyOnly && { session: rateWindow(usedPercent, resetsAt, 300) }),
                weekly: rateWindow(usedPercent, NOW + 24 * HOUR_MS, 10_080)
              },
              provider
            ),
          refresh: () => false
        }
      },
      hold: { cut: 't1' },
      demand: { provider, scope: 'all' },
      now: NOW + 40_000,
      roomAt: () => undefined
    })
  expect(verdict('claude', 100).resetsAt).toBe(resetsAt)
  expect(verdict('claude', 60)).toMatchObject({ resetsAt: NOW + 20_000, early: 'unnamed' })
  expect(verdict('codex', 100).resetsAt).toBe(resetsAt)
  expect(verdict('codex', 60)).toMatchObject({ resetsAt: NOW + 20_000, early: 'unnamed' })
  const limit300 = usageLimitFromBlockers([
    { provider: 'codex', scope: 'window', minutes: 300, resetsAt }
  ])!
  expect(verdict('codex', 60, limit300, true)).toMatchObject({
    resetsAt: NOW + 20_000,
    early: 'named'
  })
})

it.each(['claude', 'codex'] as const)(
  'releases at most two queued %s briefs early for an unnamed stop when automatic continue is off, then waits for the date',
  async (provider) => {
    const resetsAt = NOW + 2 * HOUR_MS
    const usageLimit = { resetsAt }
    const { current, fence, pass } = await sameAccountLimitedChat({
      provider,
      usageLimit,
      enabled: () => false
    })
    const journal = (await current.host.conversation(SESSION)).journal
    let [handedOver, at] = [0, NOW]
    for (let i = 0; i < 4; i++) {
      const card = await queuedBrief(current, `d${i}`)
      at += 60_000
      const fresh = sameAccountReading(
        at - 1_000,
        {
          session: rateWindow(60, resetsAt, 300),
          weekly: rateWindow(60, NOW + 24 * HOUR_MS, 10_080)
        },
        provider
      )
      await pass(at, fresh)
      await pass(at + 20_000, fresh)
      if (journal.queuedMessages.releasedMailTurn !== undefined) {
        await eventually(async () =>
          expect((await current.handoff(card))?.handedOverAt).toBeDefined()
        )
      }
      if ((await current.handoff(card))?.handedOverAt !== undefined) {
        handedOver++
        const id = await current.handoffId(card)
        await current.settleAccepted(id, `refused-${i}`)
        const turn = {
          fence: fence(),
          name: `refused-${i}`,
          at: at + 25_000,
          userItemId: agentJournalSubmissionKey(id)
        }
        await appendFailedTurn(
          journal,
          turn,
          agentSessionFailureFact('usageLimitReached', { usageLimit })
        )
      }
    }
    expect(handedOver).toBe(2)
    expect(await journal.reads.usageLimitCut()).toMatchObject({
      block: { startedAt: NOW, earlyTries: 2 }
    })
  }
)

it('publishes room when continue is off or cancelled and keeps the stored date and queue hold while scheduled', async () => {
  const resetsAt = NOW + 24 * HOUR_MS
  let enabled = false
  const { current, pass, actions } = await sameAccountLimitedChat({
    provider: 'claude',
    usageLimit: { resetsAt },
    enabled: () => enabled
  })
  const first = await actions.queue('first')
  await actions.queue('second')
  const fresh = sameAccountReading(
    NOW + 10_000,
    { session: rateWindow(10, NOW + 2 * HOUR_MS, 300), weekly: rateWindow(10, resetsAt, 10_080) },
    'claude'
  )

  const read = () => current.host.readUsageLimitContinue(SESSION)
  expect(await pass(NOW + 30_000, fresh)).toEqual([])
  expect(await read()).toMatchObject({ state: 'off', resetsAt, continueAt: NOW + 10_000 })

  enabled = true
  const cut = (await (await current.host.conversation(SESSION)).journal.reads.usageLimitCut())!
  const key = { sessionId: SESSION, turnItemId: cut.turnItemId, resetsAt }
  await current.host.usageLimitContinue.cancel(key)
  expect(await pass(NOW + 30_000, fresh)).toEqual([])
  expect(await read()).toMatchObject({ state: 'cancelled', resetsAt, continueAt: NOW + 10_000 })

  await current.host.usageLimitContinue.resume(key)
  const scheduled = await read()
  expect(scheduled).toMatchObject({ state: 'scheduled', resetsAt })
  expect(scheduled?.continueAt).toBeUndefined()
  expect([await actions.send(first), await actions.sendAll(), await actions.resume()]).toEqual([
    LIMITED,
    LIMITED,
    LIMITED
  ])
  expect(await pass(NOW + 30_000, fresh)).toHaveLength(1)
})
