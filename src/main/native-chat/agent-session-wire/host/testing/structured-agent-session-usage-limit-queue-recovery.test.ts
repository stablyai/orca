import { afterEach, expect, it } from 'vitest'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import {
  usageLimitFromBlockers,
  type AgentSessionUsageLimit
} from '../../../../../shared/agent-session/failures/agent-session-usage-limit'
import { agentJournalSubmissionKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  automaticAccountSwitchAfter,
  type AutomaticAccountSwitchSettings
} from '../../../../../shared/settings/host-owned-settings'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider
} from '../../../../providers/accounts/automatic-switch-adapter'
import { OrcaRuntimeService } from '../../../../runtime/orca-runtime'
import { OrchestrationDb } from '../../../../runtime/orchestration/db/orchestration-db'
import { usageLimitAccountSources } from '../../../../runtime/agent-session/installation/usage-limit-account-usage'
import { accountHoldVerdict } from '../../recovery/structured-agent-session-usage-limit-account-verdict'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestAttachParams,
  hostTestMessage,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  eventually,
  type RigSendOptions
} from './structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  appendFailedTurn,
  appendUsageLimitedTurn
} from './structured-agent-session-usage-limited-turn.test-fixture'

const RESET = NOW + 60_000
let rig: QueuedMessageTestRig | undefined
afterEach(async () => rig?.dispose())

function reading(usedPercent: number, updatedAt: number, resetsAt = RESET): ProviderRateLimits {
  return {
    provider: 'codex',
    session: null,
    weekly: { usedPercent, windowMinutes: 10_080, resetsAt, resetDescription: null },
    updatedAt,
    error: null,
    status: 'ok'
  }
}

async function relaunchedChat(reset: number | null = RESET) {
  let clock = NOW
  let enabled = true
  let homePath = join(tmpdir(), 'orca-usage-fixture', 'a')
  const nextHome = join(tmpdir(), 'orca-usage-fixture', 'b')
  const readingSource = { home: nextHome, provenance: 'fixture' }
  const settings = {}
  let limits: ProviderRateLimits | null = null
  const requested: unknown[] = []
  const accountHome = () => ({ variable: 'CODEX_HOME' as const, path: homePath })
  const sources = usageLimitAccountSources({
    rateLimits: () => ({
      usageReadingAccount: () => (limits ? readingSource : null),
      usageReading: () => limits,
      requestUsageReading: (_provider, options) => {
        requested.push(options)
        return true
      }
    }),
    settings: () => settings,
    shellEnvironment: async () => ({}),
    shellEnvironmentRevision: () => 1,
    claudeLaunchEnv: () => ({}),
    processEnvironment: {}
  })
  const current = await createQueuedMessageTestRig({
    now: () => clock,
    restartable: true,
    acquiredAccountHome: accountHome,
    usageLimitAutoContinue: {
      isEnabled: () => enabled,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {},
      ...sources
    }
  })
  rig = current
  const { host, store } = current
  host.deps.launchAccountHome = async () => accountHome()
  const fence = () => store.getRecord(SESSION)!.lease.runtimeFence
  const attach = (expectedFence: number) =>
    host.attach(QUEUED_RIG_CALLER, hostTestAttachParams(expectedFence))
  const ready = () =>
    eventually(() =>
      expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
    )
  await ready()
  await store.setSessionTabVisibility(SESSION, true)
  const journal = (await host.conversation(SESSION)).journal
  const cutFence = fence()
  await appendUsageLimitedTurn(journal, { fence: cutFence, resetsAt: reset })

  const rest = () => {
    const { lifetime } = host.collaboratorsForTests()
    return host.serialize(SESSION, () =>
      lifetime.stopAgent(SESSION, { cause: 'evict', resting: true })
    )
  }
  const relaunch = async () => {
    const previous = fence()
    await rest()
    expect(await attach(fence())).toMatchObject({ ok: true })
    await ready()
    expect(store.getRecord(SESSION)?.launchedAccount).toEqual({
      fence: fence(),
      accountHome: accountHome(),
      route: 'unknown'
    })
    expect(fence()).toBeGreaterThan(previous)
  }

  homePath = nextHome
  await relaunch()
  expect(await journal.reads.usageLimitCut()).toMatchObject({
    fence: cutFence,
    ...(reset === null ? {} : { resetsAt: reset })
  })

  return {
    current,
    fence,
    host,
    journal,
    relaunch,
    rest,
    requested,
    setEnabled: (next: boolean) => {
      enabled = next
    },
    pass: async (offset: number, next: ProviderRateLimits | null) => {
      clock = NOW + offset
      limits = next
      await host.usageLimitContinue.tick()
      return (await journal.reads.pendingSubmissions()).filter(({ origin }) => origin === 'host')
    }
  }
}

/** Accepts automatic continue's submission `id`, then completes its turn at `at`. */
async function completeContinue(
  {
    current,
    journal,
    fence
  }: Pick<Awaited<ReturnType<typeof relaunchedChat>>, 'current' | 'journal' | 'fence'>,
  id: string,
  at: number
) {
  await current.settleAccepted(id, 'continued')
  await journal.appendItem(
    { provider: 'codex', threadId: THREAD, turnId: 'completed-continue', ordinal: 0 },
    {
      kind: 'turn',
      turnId: 'completed-continue',
      userItemId: agentJournalSubmissionKey(id),
      state: 'completed',
      outcome: 'success',
      startedAt: at,
      completedAt: at
    },
    { fence: fence(), turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
}

it('resumes on fresh quota after a relaunch and delivers the mail held behind the failed turn', async () => {
  const { current, fence, journal, pass, rest } = await relaunchedChat()
  const mail = await current.send('check the build', 'queue-if-active', {
    internal: true,
    from: { kind: 'agent', senders: [], orchestration: null }
  }).result
  if (!mail.ok || !('queued' in mail.value)) {
    throw new Error('Expected mail to queue behind the failed turn')
  }
  const card = mail.value.queued.messageId
  expect(await current.queuePause()).toEqual({ reason: 'failed' })
  await rest()
  expect(await pass(5_000, reading(0, NOW + 5_000))).toEqual([])
  const sent = await pass(20_000, reading(0, NOW + 20_000))
  expect(sent).toHaveLength(1)
  const id = sent[0]!.clientMessageId
  await eventually(async () => expect((await current.submission(id))?.handedOverAt).toBeDefined())
  expect(await current.handoff(card)).toBeUndefined()
  await completeContinue({ current, journal, fence }, id, NOW + 20_000)
  await eventually(async () => expect((await current.handoff(card))?.handedOverAt).toBeDefined())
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

/** Queues a brief behind the usage-limited turn and returns its card. */
async function queuedBrief(current: QueuedMessageTestRig, dispatchId?: string): Promise<string> {
  const sent = await current.send('follow up', 'queue-if-active', taskBrief(dispatchId)).result
  if (!sent.ok || !('queued' in sent.value)) {
    throw new Error('Expected the brief to queue behind the limited request')
  }
  return sent.value.queued.messageId
}

it('hands over a task brief sent after a limit nobody continues resets', async () => {
  const { current, journal, pass, setEnabled } = await relaunchedChat()
  setEnabled(false)
  await pass(65_000, reading(0, NOW + 65_000))
  await pass(80_000, reading(0, NOW + 80_000))
  expect(await journal.queuedMessages.failureHolds()).toBe(false)
  const brief = current.send('follow up', 'queue-if-active', taskBrief())
  expect(await brief.result).toMatchObject({ ok: true, value: { submission: expect.anything() } })
  await eventually(async () =>
    expect((await current.submission(brief.id))?.handedOverAt).toBeDefined()
  )
})

it('releases a waiting task brief but not a queued draft once the limit resets', async () => {
  const { current, fence, journal, pass, setEnabled } = await relaunchedChat()
  setEnabled(false)
  await journal.queuedMessages.insert({ messageId: 'draft', body: hostTestMessage('my draft') })
  const card = await queuedBrief(current)
  await pass(5_000, reading(100, NOW + 5_000))
  expect(await journal.queuedMessages.get(card)).toMatchObject({ state: 'waiting' })
  await pass(65_000, reading(0, NOW + 65_000))
  await pass(80_000, reading(0, NOW + 80_000))
  await eventually(async () => expect((await current.handoff(card))?.handedOverAt).toBeDefined())
  await completeContinue({ current, journal, fence }, await current.handoffId(card), NOW + 80_001)
  expect(await journal.queuedMessages.pauses()).toMatchObject([{ messageIds: ['draft'] }])
  expect(await journal.queuedMessages.get('draft')).toMatchObject({ state: 'waiting' })
})

it('never hands over a held brief whose Dispatch was stopped or abandoned', async () => {
  const { current, journal, pass, setEnabled } = await relaunchedChat()
  setEnabled(false)
  const db = new OrchestrationDb(':memory:')
  const runtime = new OrcaRuntimeService()
  runtime.setOrchestrationDb(db)
  current.host.deps.queuedAgentMessageOwed = (id, from) =>
    runtime.structuredSessionMail.owed(id, from)
  const run = db.createRun({ objective: 'x', coordinatorHandle: null, coordinatorPaneKey: null })
  const heldBrief = async () => {
    const { dispatch } = db.createStartingWorkerDispatch({
      taskSpec: 'follow up',
      taskRunId: run.id,
      creator: { kind: 'terminal', handle: 'term_coordinator' },
      maxDepth: 3,
      startOptions: {},
      runtimeEpoch: 'epoch'
    })
    db.markWorkerStartUnknown(dispatch.id, 'turn_start_unobserved', 'queued')
    return { dispatchId: dispatch.id, card: await queuedBrief(current, dispatch.id) }
  }
  try {
    const abandoned = await heldBrief()
    const stopped = await heldBrief()
    const live = await heldBrief()
    db.abandonWorkerDispatch(abandoned.dispatchId, 'epoch')
    db.beginWorkerStop(stopped.dispatchId, 'epoch')
    await pass(65_000, reading(0, NOW + 65_000))
    await pass(80_000, reading(0, NOW + 80_000))
    await eventually(async () =>
      expect((await current.handoff(live.card))?.handedOverAt).toBeDefined()
    )
    for (const { card } of [abandoned, stopped]) {
      expect(await journal.queuedMessages.get(card)).toMatchObject({ state: 'withdrawn' })
      expect(await current.handoff(card)).toBeUndefined()
    }
  } finally {
    db.close()
  }
})

it('discards stale quota when the chat relaunches while its account is being resolved', async () => {
  const { host, pass, relaunch } = await relaunchedChat()
  const stale = reading(0, NOW - 1)
  expect(await pass(5_000, stale)).toEqual([])
  const resolve = host.deps.launchAccountHome!
  host.deps.launchAccountHome = async (...args) => {
    host.deps.launchAccountHome = resolve
    await relaunch()
    return resolve(...args)
  }
  expect(await pass(20_000, stale)).toEqual([])
  expect(await pass(25_000, stale)).toEqual([])
  expect(await pass(30_000, reading(0, NOW + 30_000))).toEqual([])
  expect(await pass(45_000, reading(0, NOW + 45_000))).toHaveLength(1)
})

// Startup must commit ownership before this recovery race can reach journal admission.
it('refuses a continue when startup proves a new launch before the journal accepts it', async () => {
  const { current, journal, pass, rest } = await relaunchedChat()
  const { store } = current
  await rest()
  const previous = store.getRecord(SESSION)!
  const { record } = await store.reserveOwner({
    sessionId: SESSION,
    location: previous.location,
    provider: previous.provider,
    accountHome: previous.accountHome,
    expectedFence: previous.lease.runtimeFence,
    claimKeyId: 'key-1',
    handoffOperationId: null,
    probe: { outcome: 'indeterminate', reason: 'fixture' },
    spawnToken: 'next-start',
    operation: {
      callerKey: QUEUED_RIG_CALLER.callerKey,
      operationId: hostTestOperationId(),
      fingerprint: 'reserve-next-start'
    },
    now: NOW
  })
  const fence = record.lease.runtimeFence
  await store.commitProcessIdentity({
    sessionId: SESSION,
    fence,
    process: { hostId: 'local', pid: 4242, processStartTimeMs: NOW, spawnToken: 'next-start' },
    now: NOW
  })
  expect(record.launchedAccount!.fence).toBeLessThan(fence)
  expect(await pass(5_000, reading(0, NOW + 5_000))).toEqual([])

  const write = journal.write.bind(journal)
  let attempted: string | undefined
  journal.write = async (operation, prepare) => {
    if (operation.kind === 'send-admission' && operation.continuationOfTurnItemId) {
      attempted = operation.input.clientMessageId
      await store.proveOwner({
        sessionId: SESSION,
        fence,
        launchAccount: { kind: 'fresh', route: 'unknown', accountHome: previous.accountHome },
        now: NOW + 20_000
      })
    }
    return write(operation, prepare)
  }
  expect(await pass(20_000, reading(0, NOW + 20_000))).toEqual([])
  expect(attempted).toBeDefined()
  expect(store.getRecord(SESSION)?.launchedAccount?.fence).toBe(fence)
  expect(await journal.reads.submission(attempted!)).toBeUndefined()
}, 90_000)

const HOUR_MS = 60 * 60_000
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

async function sameAccountLimitedChat(opts: {
  provider?: 'claude' | 'codex'
  usageLimit: AgentSessionUsageLimit
  settings?: AutomaticAccountSwitchSettings
  enabled?: () => boolean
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
      requestUsageReading: () => true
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
    agentSessionFailureFact('usageLimitReached', { usageLimit: opts.usageLimit })
  )
  const pass = async (at: number, next: ProviderRateLimits | null) => {
    clock = at
    limits = next
    await current.host.usageLimitContinue.tick()
    const j = (await current.host.conversation(SESSION)).journal
    return (await j.reads.pendingSubmissions()).filter(({ origin }) => origin === 'host')
  }
  return { current, fence, pass }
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
          session: rateWindow(51, NOW + 2 * HOUR_MS, 300),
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
        session: rateWindow(99, NOW + 2 * HOUR_MS, 300),
        weekly: rateWindow(0, NOW + 24 * HOUR_MS, 10_080)
      }),
      sameAccountReading(NOW + 10_000, {
        session: rateWindow(0, NOW + 2 * HOUR_MS, 300),
        weekly: rateWindow(60, NOW + 24 * HOUR_MS, 10_080)
      })
    ],
    recovered: sameAccountReading(NOW + 27_000, {
      session: rateWindow(0, NOW + 2 * HOUR_MS, 300),
      weekly: rateWindow(50, NOW + 24 * HOUR_MS, 10_080)
    })
  }
])(
  'tries a $label once early, holds after refusal across host restart, then continues at the date',
  async ({ provider, resetsAt, usageLimit, blocked, recovered }) => {
    const { current, fence, pass } = await sameAccountLimitedChat({ provider, usageLimit })
    for (const sample of blocked) {
      expect(await pass(NOW + 26_000, sample)).toEqual([])
    }
    expect(await pass(NOW + 37_000, recovered)).toEqual([])
    const first = await pass(NOW + 43_000, recovered)
    expect(first).toHaveLength(1)
    const id = first[0]!.clientMessageId
    await eventually(async () => expect((await current.submission(id))?.handedOverAt).toBeDefined())
    await current.settleAccepted(id, 'early-try')
    const journal = (await current.host.conversation(SESSION)).journal
    await appendFailedTurn(
      journal,
      {
        fence: fence(),
        name: 'refused-early-try',
        at: NOW + 50_000,
        userItemId: agentJournalSubmissionKey(id)
      },
      agentSessionFailureFact('usageLimitReached', { usageLimit })
    )
    expect(await journal.reads.usageLimitCut()).toMatchObject({ chain: 1 })

    await current.crashRestartHostFromDisk()
    await current.store.setSessionTabVisibility(SESSION, true)
    const afterRefusal = sameAccountReading(
      NOW + 60_000,
      {
        session: rateWindow(0, NOW + 2 * HOUR_MS, 300),
        weekly: rateWindow(0, NOW + 24 * HOUR_MS, 10_080)
      },
      provider
    )
    expect(await pass(NOW + 80_000, afterRefusal)).toEqual([])
    expect(await pass(resetsAt - 5_000, afterRefusal)).toEqual([])

    const atDate = sameAccountReading(
      resetsAt + 5_000,
      {
        session: rateWindow(0, resetsAt + 5 * HOUR_MS, 300),
        weekly: rateWindow(0, resetsAt + 24 * HOUR_MS, 10_080)
      },
      provider
    )
    const second = await pass(resetsAt + 20_000, atDate)
    expect(second).toHaveLength(1)
  }
)

it('skips early try for pre-cutoff, mixed model/credit, monthly-only, and Codex date-only stops', async () => {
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
    settings?: AutomaticAccountSwitchSettings
    sample?: ProviderRateLimits
  }[] = [
    {
      label: 'pre-cutoff',
      provider: 'claude',
      usageLimit: { resetsAt },
      settings: {
        automaticAccountSwitching: true,
        automaticAccountSwitchFloors: { claude: NOW + 1 }
      }
    },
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
      label: 'monthly-only',
      provider: 'claude',
      usageLimit: { resetsAt: NOW + 24 * HOUR_MS },
      sample: sameAccountReading(
        NOW + 10_000,
        { monthly: rateWindow(0, NOW + 24 * HOUR_MS, 43_200) },
        'claude'
      )
    },
    { label: 'codex date-only', provider: 'codex', usageLimit: { resetsAt } }
  ]
  const unexpected: string[] = []
  for (const c of cases) {
    const chat = await sameAccountLimitedChat({
      provider: c.provider,
      usageLimit: c.usageLimit,
      settings: c.settings
    })
    if ((await chat.pass(NOW + 30_000, c.sample ?? freshRoom(c.provider))).length > 0) {
      unexpected.push(c.label)
    }
    await chat.current.dispose()
    rig = undefined
  }
  expect(unexpected).toEqual([])
  const postPick = await sameAccountLimitedChat({
    provider: 'claude',
    usageLimit: { resetsAt },
    settings: { automaticAccountSwitching: true, automaticAccountSwitchFloors: { claude: NOW - 1 } }
  })
  expect(await postPick.pass(NOW + 30_000, freshRoom('claude'))).toHaveLength(1)
})

it('treats an empty blockers list as a date-only stop rather than recovered', () => {
  const resetsAt = NOW + 2 * HOUR_MS
  const verdict = (provider: 'claude' | 'codex', usedPercent: number) =>
    accountHoldVerdict({
      cut: { turnItemId: 't1', chain: 0, turnEndedAt: NOW, resetsAt, blockers: [] },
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
                session: rateWindow(usedPercent, resetsAt, 300),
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
  expect(verdict('claude', 99).resetsAt).toBe(resetsAt)
  expect(verdict('claude', 0).resetsAt).toBe(NOW + 20_000)
  expect(verdict('codex', 0).resetsAt).toBe(resetsAt)
})

it('never hands over queued briefs early for an unnamed stop when automatic continue is off', async () => {
  const resetsAt = NOW + 2 * HOUR_MS
  const usageLimit = { resetsAt }
  const { current, fence, pass } = await sameAccountLimitedChat({
    provider: 'claude',
    usageLimit,
    enabled: () => false
  })
  const journal = (await current.host.conversation(SESSION)).journal
  let handedOver = 0
  let at = NOW
  for (let i = 0; i < 4; i++) {
    const card = await queuedBrief(current, `d${i}`)
    at += 60_000
    const fresh = sameAccountReading(
      at - 1_000,
      {
        session: rateWindow(10, resetsAt, 300),
        weekly: rateWindow(10, NOW + 24 * HOUR_MS, 10_080)
      },
      'claude'
    )
    await pass(at, fresh)
    await pass(at + 20_000, fresh)
    if (journal.queuedMessages.releasedMailTurn !== undefined) {
      await eventually(async () =>
        expect((await current.handoff(card))?.handedOverAt).toBeDefined()
      )
    }
    const given = await current.handoff(card)
    if (given?.handedOverAt !== undefined) {
      handedOver++
      const id = await current.handoffId(card)
      await current.settleAccepted(id, `refused-${i}`)
      await appendFailedTurn(
        journal,
        {
          fence: fence(),
          name: `refused-${i}`,
          at: at + 25_000,
          userItemId: agentJournalSubmissionKey(id)
        },
        agentSessionFailureFact('usageLimitReached', { usageLimit })
      )
    }
  }
  expect(handedOver).toBe(0)
})

it('keeps the stored reset date in published state for an unnamed stop when continue is off or cancelled', async () => {
  const resetsAt = NOW + 24 * HOUR_MS
  let enabled = false
  const { current, pass } = await sameAccountLimitedChat({
    provider: 'claude',
    usageLimit: { resetsAt },
    enabled: () => enabled
  })
  const fresh = sameAccountReading(
    NOW + 10_000,
    {
      session: rateWindow(10, NOW + 2 * HOUR_MS, 300),
      weekly: rateWindow(10, resetsAt, 10_080)
    },
    'claude'
  )

  expect(await pass(NOW + 30_000, fresh)).toEqual([])
  const off = await current.host.readUsageLimitContinue(SESSION)
  expect(off).toMatchObject({ state: 'off', resetsAt })
  expect(off?.continueAt).toBeUndefined()

  enabled = true
  const cut = (await (await current.host.conversation(SESSION)).journal.reads.usageLimitCut())!
  await current.host.usageLimitContinue.cancel({
    sessionId: SESSION,
    turnItemId: cut.turnItemId,
    resetsAt
  })
  expect(await pass(NOW + 30_000, fresh)).toEqual([])
  const cancelled = await current.host.readUsageLimitContinue(SESSION)
  expect(cancelled).toMatchObject({ state: 'cancelled', resetsAt })
  expect(cancelled?.continueAt).toBeUndefined()

  await current.host.usageLimitContinue.resume({
    sessionId: SESSION,
    turnItemId: cut.turnItemId,
    resetsAt
  })
  expect(await current.host.readUsageLimitContinue(SESSION)).toMatchObject({
    state: 'scheduled',
    resetsAt,
    continueAt: NOW + 10_000
  })
  expect(await pass(NOW + 30_000, fresh)).toHaveLength(1)
})
