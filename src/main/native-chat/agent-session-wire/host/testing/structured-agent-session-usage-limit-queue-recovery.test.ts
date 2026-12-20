import { afterEach, expect, it } from 'vitest'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  agentSessionFailureFact,
  type AgentSessionFailureFact,
  type AgentSessionFailureKind
} from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentJournalSubmissionKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS } from '../../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { usageLimitAccountSources } from '../../../../runtime/agent-session/installation/usage-limit-account-usage'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestAttachParams,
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
import { usageLimitContinueMutation } from '../../recovery/structured-agent-session-usage-limit-continue-message'
import { UsageLimitAccountHolds } from '../../recovery/structured-agent-session-usage-limit-account-hold'
import {
  evaluateUsageLimitMailHold,
  UsageLimitMailHoldTracker
} from '../../recovery/structured-agent-session-usage-limit-mail-hold'
import { USAGE_LIMIT_UNKNOWN_RESET_HOLD_MS } from '../../../agent-session-journal/queued-messages/usage-limit-mail-hold-facts'
import { StructuredAgentSessionQueuedMessageDrain } from '../../delivery/structured-agent-session-queued-messages'
import { structuredAgentSessionCompactBody } from '../../operations/structured-agent-session-command-turn'

const RESET = NOW + 60_000
let rig: QueuedMessageTestRig | undefined
afterEach(async () => rig?.dispose())

function reading(usedPercent: number, updatedAt: number): ProviderRateLimits {
  return {
    provider: 'codex',
    session: null,
    weekly: { usedPercent, windowMinutes: 10_080, resetsAt: RESET, resetDescription: null },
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

const AGENT_MAIL: RigSendOptions = {
  internal: true,
  from: {
    kind: 'agent',
    senders: [],
    orchestration: { message: 'mail-notice', mailbox: 'fixture', dispatchId: null, messages: [] }
  }
}

/** A ready, visible chat with automatic continue on, whose journal a case writes turns into. */
async function autoContinueChat() {
  let clock = NOW
  const current = await createQueuedMessageTestRig({
    now: () => clock,
    restartable: true,
    usageLimitAutoContinue: {
      isEnabled: () => true,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {}
    }
  })
  rig = current
  const { host, store } = current
  await eventually(() =>
    expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  await store.setSessionTabVisibility(SESSION, true)
  const { journal } = await host.conversation(SESSION)
  const fence = () => store.getRecord(SESSION)!.lease.runtimeFence
  return {
    current,
    journal,
    fence,
    /** Moves the clock, then runs one automatic-continue pass. */
    tick: async (at: number) => {
      clock = at
      await host.usageLimitContinue.tick()
    },
    /** A /compact command turn that `failure` ended, the account's usage limit by default. */
    failedCompact: async ({
      opener = structuredAgentSessionCompactBody(),
      failure = agentSessionFailureFact('usageLimitReached', { usageLimit: { resetsAt: RESET } })
    }: {
      opener?: ReturnType<typeof structuredAgentSessionCompactBody>
      failure?: AgentSessionFailureFact
    } = {}) => {
      await journal.appendItem({ provider: 'orca', clientMessageId: 'compact' }, opener, {
        fence: fence(),
        turnScope: AGENT_JOURNAL_THREAD_SCOPE
      })
      await appendFailedTurn(
        journal,
        {
          fence: fence(),
          name: 'compact:compact',
          userItemId: agentJournalSubmissionKey('compact')
        },
        failure
      )
    }
  }
}

it.each([
  { name: 'an idle compaction', opener: structuredAgentSessionCompactBody(undefined, true) },
  { name: 'a sent /compact', opener: structuredAgentSessionCompactBody() }
])('delivers mail after $name hits the usage limit', async ({ opener }) => {
  const { current, journal, tick, failedCompact } = await autoContinueChat()
  await failedCompact({ opener })
  expect(await journal.reads.usageLimitCut()).toBeNull()
  // Mail runs past the limited /compact's pause, which still records its own usage limit.
  expect(await journal.queuedMessages.pauses()).toMatchObject([
    { reason: 'failed', mailRuns: true, usageLimit: true }
  ])
  await tick(RESET + 1)
  const mail = current.send('new work', 'queue-if-active', AGENT_MAIL)
  expect(await mail.result).toMatchObject({ ok: true })
  await eventually(() =>
    expect(current.dispatch.mock.calls.map(([call]) => call.clientMessageId)).toEqual([mail.id])
  )
  await tick(RESET + 1)
  expect((await journal.reads.pendingSubmissions()).map((send) => send.clientMessageId)).toEqual([
    mail.id
  ])
})

it('holds mail behind a usage-limited /compact until automatic continue resumes the earlier limited request', async () => {
  const { current, journal, fence, tick, failedCompact } = await autoContinueChat()
  await appendUsageLimitedTurn(journal, { fence: fence(), resetsAt: RESET })
  const request = await journal.reads.usageLimitCut()
  expect(request).not.toBeNull()
  await failedCompact()
  expect(await journal.reads.usageLimitCut()).toEqual(request)
  const mail = await current.send('new work', 'queue-if-active', AGENT_MAIL).result
  if (!mail.ok || !('queued' in mail.value)) {
    throw new Error('Expected mail to queue behind the limited request')
  }
  const card = mail.value.queued.messageId
  expect(await current.queuePause()).toEqual({ reason: 'failed' })
  expect(current.dispatch).not.toHaveBeenCalled()

  const at = RESET + 20_000
  await tick(at)
  const sent = (await journal.reads.pendingSubmissions()).filter(({ origin }) => origin === 'host')
  expect(sent).toHaveLength(1)
  const id = sent[0]!.clientMessageId
  await eventually(() =>
    expect(current.dispatch.mock.calls.map(([call]) => call.clientMessageId)).toEqual([id])
  )
  expect(await current.handoff(card)).toBeUndefined()
  await completeContinue({ current, journal, fence }, id, at)
  await eventually(async () => expect((await current.handoff(card))?.handedOverAt).toBeDefined())
})

it.each<AgentSessionFailureKind>(['providerResponseFailed', 'contextFull'])(
  'delivers mail after a /compact fails with %s behind an earlier limited request',
  async (kind) => {
    const { current, journal, fence, failedCompact } = await autoContinueChat()
    await appendUsageLimitedTurn(journal, { fence: fence(), resetsAt: RESET })
    await failedCompact({ failure: agentSessionFailureFact(kind) })
    expect(await journal.reads.usageLimitCut()).not.toBeNull()
    const [pause, ...rest] = await journal.queuedMessages.pauses()
    expect(rest).toEqual([])
    expect(pause).toMatchObject({ reason: 'failed', mailRuns: true })
    expect(pause?.usageLimit).toBeUndefined()
    const mail = current.send('new work', 'queue-if-active', AGENT_MAIL)
    expect(await mail.result).toMatchObject({ ok: true })
    await eventually(() =>
      expect(current.dispatch.mock.calls.map(([call]) => call.clientMessageId)).toEqual([mail.id])
    )
  }
)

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

it('discards stale quota when the chat relaunches before the retry is admitted', async () => {
  const { host, pass, relaunch } = await relaunchedChat()
  const stale = reading(0, NOW + 5_000)
  expect(await pass(5_000, stale)).toEqual([])
  const send = host.send
  host.send = async (...args) => {
    host.send = send
    await relaunch()
    return send(...args)
  }
  expect(await pass(20_000, stale)).toEqual([])
  expect(await pass(25_000, reading(0, NOW + 25_000))).toEqual([])
  expect(await host.readUsageLimitContinue(SESSION)).toMatchObject({ continueAt: NOW + 25_000 })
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

it('holds a retry when the account is exhausted without waking an idle reading', async () => {
  const { pass, requested } = await relaunchedChat()
  expect(await pass(5_000, null)).toEqual([])
  expect(requested).toEqual([])
  expect(await pass(20_000, reading(100, NOW + 20_000))).toEqual([])
  expect(await pass(45_000, reading(100, NOW + 45_000))).toEqual([])
})

it('continues a known-reset relaunched cut after its normal reading wait', async () => {
  const { pass, requested } = await relaunchedChat()
  expect(await pass(75_000, null)).toEqual([])
  expect(requested).toContainEqual({})
  expect(await pass(195_000, null)).toHaveLength(1)
})

it('waits for normal fresh room without switch-only refresh before a resetless relaunched cut continues', async () => {
  const { current, host, pass, requested } = await relaunchedChat(null)
  expect(await pass(5_000, null)).toEqual([])
  expect(requested).toEqual([])
  expect(await host.readUsageLimitContinue(SESSION)).toBeUndefined()
  expect(
    await pass(20_000, { ...reading(0, NOW + 20_000), status: 'error', error: 'offline' })
  ).toEqual([])
  expect(await pass(35_000, reading(0, NOW - 1))).toEqual([])
  expect(await pass(50_000, { ...reading(0, NOW + 50_000), weekly: null })).toEqual([])
  expect(requested).toEqual([])
  const sent = await pass(65_000, reading(0, NOW + 65_000))
  expect(sent).toHaveLength(1)
  await eventually(async () =>
    expect((await current.submission(sent[0]!.clientMessageId))?.handedOverAt).toBeDefined()
  )
})

it('publishes no continue time for a resetless relaunched cut while auto-continue is off', async () => {
  const { host, pass, setEnabled } = await relaunchedChat(null)
  setEnabled(false)
  expect(await pass(5_000, null)).toEqual([])
  expect(await host.readUsageLimitContinue(SESSION)).toBeUndefined()
})

it('continues a resetless relaunched cut when fresh room arrives after a day held', async () => {
  const { current, pass } = await relaunchedChat(null)
  const roomAt = NOW + NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS + 5_000
  const sent = await pass(NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS + 5_000, reading(0, roomAt))
  expect(sent).toHaveLength(1)
  await eventually(async () =>
    expect((await current.submission(sent[0]!.clientMessageId))?.handedOverAt).toBeDefined()
  )
})

it('does not request switch-only refresh for a resetless relaunch after its synthetic reset is overdue', async () => {
  const { pass, requested } = await relaunchedChat(null)
  await pass(NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS + 5_000, null)
  expect(requested).toEqual([])
})

it('continues a resetless relaunched cut when room follows a day-old unknown spent window', async () => {
  const { current, pass } = await relaunchedChat(null)
  expect(
    await pass(5_000, {
      ...reading(100, NOW + 5_000),
      weekly: { usedPercent: 100, windowMinutes: 10_080, resetsAt: null, resetDescription: null }
    })
  ).toEqual([])
  const roomAt = NOW + NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS + 10_000
  const sent = await pass(NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS + 10_000, reading(0, roomAt))
  expect(sent).toHaveLength(1)
  await eventually(async () =>
    expect((await current.submission(sent[0]!.clientMessageId))?.handedOverAt).toBeDefined()
  )
})

it.each([
  { name: 'foreground native chat', background: false },
  { name: 'background chat', background: true }
])(
  'caps resetless continuations after switch-derived resets in a $name',
  async ({ background }) => {
    const { current, fence, host, journal, pass, relaunch } = await relaunchedChat(null)
    if (background) {
      await current.store.setSessionTabVisibility(SESSION, false, undefined, { background: true })
    }

    for (let count = 0; count < 5; count++) {
      const cut = await journal.reads.usageLimitCut()
      expect(cut).toMatchObject({ chain: count })
      const mutation = await usageLimitContinueMutation({
        sessionId: SESSION,
        cut: { ...cut!, resetsAt: NOW + (count + 1) * 60_000, resetFromSwitch: true },
        at: NOW + count,
        expectedRuntimeFence: fence()
      })
      const id = mutation.envelope.clientOperationId
      expect(await host.send(QUEUED_RIG_CALLER, mutation)).toMatchObject({ ok: true })
      await current.settleAccepted(id, id)
      await appendUsageLimitedTurn(journal, {
        fence: fence(),
        resetsAt: null,
        name: `resetless-${count}`,
        at: NOW + count + 1,
        userItemId: agentJournalSubmissionKey(id)
      })
    }

    expect(await journal.reads.usageLimitCut()).toMatchObject({ chain: 5 })
    await relaunch()
    expect(await pass(5_000, reading(0, NOW + 5_000))).toEqual([])
    expect(await pass(20_000, reading(0, NOW + 20_000))).toEqual([])
    expect(await host.readUsageLimitContinue(SESSION)).toMatchObject({ state: 'failed' })
  }
)

async function setupMailHoldRig(opts: {
  enabled: boolean
  superseded?: () => boolean
  deferLimitTurn?: boolean
}) {
  let clock = NOW
  let superseded = false
  const current = await createQueuedMessageTestRig({
    now: () => clock,
    restartable: true,
    usageLimitAutoContinue: {
      isEnabled: () => opts.enabled,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {},
      ...(opts.superseded
        ? { isSupersededRun: () => opts.superseded!() }
        : { isSupersededRun: () => superseded })
    }
  })
  rig = current
  const { host, store } = current
  await eventually(() =>
    expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  await store.setSessionTabVisibility(SESSION, true)
  const journal = (await host.conversation(SESSION)).journal
  const fence = () => store.getRecord(SESSION)!.lease.runtimeFence
  if (!opts.deferLimitTurn) {
    await appendUsageLimitedTurn(journal, { fence: fence(), resetsAt: RESET })
  }
  return {
    current,
    host,
    store,
    journal,
    fence,
    setClock: (next: number) => {
      clock = next
    },
    setSuperseded: (next: boolean) => {
      superseded = next
    }
  }
}

it('releases held agent mail once a superseded run is cancelled while keeping personal drafts held (#73499)', async () => {
  const { current, host, store, journal, fence, setSuperseded } = await setupMailHoldRig({
    enabled: true,
    deferLimitTurn: true
  })
  const working = await current.workingSend()
  await current.settleAccepted(working, 'working')
  await journal.appendItem(
    { provider: 'orca', clientMessageId: 'usage-limited' },
    {
      kind: 'turn',
      turnId: 'usage-limited',
      providerTurnId: 'usage-limited',
      state: 'running',
      startedAt: NOW,
      userItemId: agentJournalSubmissionKey(working)
    },
    { fence: fence(), turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  const personal = await current.send('check my draft later', 'queue-if-active').result
  await appendUsageLimitedTurn(journal, {
    fence: fence(),
    resetsAt: RESET,
    userItemId: agentJournalSubmissionKey(working)
  })
  const mail = await current.send('item comment update', 'queue-if-active', AGENT_MAIL).result
  if (!personal.ok || !('queued' in personal.value) || !mail.ok || !('queued' in mail.value)) {
    throw new Error('expected personal follow-up and agent mail to queue behind usage limit')
  }
  const personalId = personal.value.queued.messageId
  const mailId = mail.value.queued.messageId
  await host.usageLimitContinue.tick()
  expect(await journal.queuedMessages.failureHolds()).toBe(true)
  expect(await current.handoff(mailId)).toBeUndefined()

  setSuperseded(true)
  await host.usageLimitContinue.tick()
  expect(store.getRecord(SESSION)?.usageLimitContinueCancel).toMatchObject({
    resetsAt: RESET
  })
  expect(await journal.queuedMessages.failureHolds()).toBe(false)
  await eventually(async () => expect((await current.handoff(mailId))?.handedOverAt).toBeDefined())
  expect(await current.handoff(personalId)).toBeUndefined()
})

it.each([
  { mode: 'auto-continue off', enabled: false, cancel: false },
  { mode: 'cancelled continue', enabled: true, cancel: true }
])(
  'keeps mail held during active quota when $mode, then releases after reset (#73499)',
  async ({ enabled, cancel }) => {
    const { current, host, journal, fence, setClock } = await setupMailHoldRig({ enabled })
    if (cancel) {
      const cut = await journal.reads.usageLimitCut()
      await host.usageLimitContinue.cancel({
        sessionId: SESSION,
        turnItemId: cut!.turnItemId,
        resetsAt: RESET
      })
    }
    setClock(NOW + 10_000)
    const mail = await current.send('teammate update', 'queue-if-active', AGENT_MAIL).result
    if (!mail.ok || !('queued' in mail.value)) {
      throw new Error(`expected agent mail to queue during active quota: ${JSON.stringify(mail)}`)
    }
    const mailId = mail.value.queued.messageId
    await host.usageLimitContinue.tick()
    expect(await journal.queuedMessages.failureHolds()).toBe(true)
    expect(await current.handoff(mailId)).toBeUndefined()

    setClock(RESET + 1_000)
    await host.usageLimitContinue.tick()
    expect(await journal.queuedMessages.failureHolds()).toBe(false)
    await eventually(async () =>
      expect((await current.handoff(mailId))?.handedOverAt).toBeDefined()
    )
    const handed = (await current.handoff(mailId))!
    await current.settleAccepted(handed.clientMessageId, 'mail-ok')
    await journal.appendItem(
      { provider: 'codex', threadId: THREAD, turnId: 'mail-ok-turn', ordinal: 0 },
      {
        kind: 'turn',
        turnId: 'mail-ok-turn',
        userItemId: agentJournalSubmissionKey(handed.clientMessageId),
        state: 'completed',
        outcome: 'success',
        startedAt: RESET + 1_000,
        completedAt: RESET + 1_000
      },
      { fence: fence(), turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    const followUpMail = current.send('later update', 'queue-if-active', AGENT_MAIL)
    const followUpResult = await followUpMail.result
    expect(followUpResult).toMatchObject({ ok: true })
    if (followUpResult.ok) {
      expect('queued' in followUpResult.value).toBe(false)
    }
  }
)

it('keeps agent mail queued while normal auto-continue is active (#73499)', async () => {
  const { current, host, journal, setClock } = await setupMailHoldRig({ enabled: true })
  setClock(NOW + 10_000)
  const mail = await current.send('wait for auto-continue', 'queue-if-active', AGENT_MAIL).result
  if (!mail.ok || !('queued' in mail.value)) {
    throw new Error(`expected agent mail to wait for auto-continue: ${JSON.stringify(mail)}`)
  }
  await host.usageLimitContinue.tick()
  expect(await journal.queuedMessages.failureHolds()).toBe(true)
  expect(await current.handoff(mail.value.queued.messageId)).toBeUndefined()
})

it('preserves blocked holds across null cuts until reset and retries failed async wakes (#73499)', async () => {
  let clock = NOW
  const wakes: { resolve: () => void; reject: (error: Error) => void }[] = []
  const current = await createQueuedMessageTestRig({
    now: () => clock,
    usageLimitAutoContinue: {
      isEnabled: () => false,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {}
    }
  })
  rig = current
  const tracker = new UsageLimitMailHoldTracker({
    host: {
      store: current.store,
      logger: current.host.deps.logger,
      usageLimitAutoContinue: {
        isEnabled: () => false,
        isWorkspaceAsleep: () => false,
        subscribe: () => () => {}
      }
    },
    holds: new UsageLimitAccountHolds(),
    attempts: new Map(),
    now: () => clock,
    onReleased: () =>
      new Promise<void>((resolve, reject) => {
        wakes.push({ resolve, reject })
      })
  })
  const cut = { turnItemId: 'limit-turn', resetsAt: RESET, turnEndedAt: NOW, chain: 0 }

  expect(tracker.observe(SESSION, cut)).toBe('blocked')
  expect(tracker.observe(SESSION, null)).toBe('none')
  expect(tracker.facts(SESSION).blockedTurnItemId).toBe('limit-turn')

  clock = RESET + 1_000
  expect(tracker.facts(SESSION).blockedTurnItemId).toBeUndefined()
  expect(tracker.facts(SESSION).releasedTurnItemId).toBe('limit-turn')

  tracker.reconcile(SESSION, cut)
  tracker.reconcile(SESSION, cut)
  expect(wakes).toHaveLength(1)

  wakes[0]!.reject(new Error('cold open failed'))
  await Promise.resolve()
  await Promise.resolve()
  tracker.reconcile(SESSION, cut)
  expect(wakes).toHaveLength(2)

  wakes[1]!.resolve()
  await Promise.resolve()
  await Promise.resolve()
  tracker.reconcile(SESSION, cut)
  expect(wakes).toHaveLength(2)
})

it('keeps future hold.resetsAt blocked when unknownReset is true and retries failed drain schedules (#73499)', async () => {
  const clock = NOW + USAGE_LIMIT_UNKNOWN_RESET_HOLD_MS + 10_000
  const current = await createQueuedMessageTestRig({
    now: () => clock,
    usageLimitAutoContinue: {
      isEnabled: () => false,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {}
    }
  })
  rig = current
  const holds = new UsageLimitAccountHolds()
  const verdictSpy = holds.verdict.bind(holds)
  holds.verdict = (...args) => ({
    ...verdictSpy(...args),
    unknownReset: true,
    resetsAt: clock + 60_000
  })
  const cut = { turnItemId: 'limit-turn', resetsAt: RESET, turnEndedAt: NOW, chain: 0 }
  expect(
    evaluateUsageLimitMailHold({
      host: {
        store: current.store,
        logger: current.host.deps.logger,
        usageLimitAutoContinue: {
          isEnabled: () => false,
          isWorkspaceAsleep: () => false,
          subscribe: () => () => {}
        }
      },
      holds,
      attempts: new Map(),
      id: SESSION,
      cut,
      now: clock
    })
  ).toBe('blocked')

  let failOnce = true
  let steps = 0
  let lastDrain: Promise<void> | undefined
  const session = current.host.collaboratorsForTests().sessions.get(SESSION)!
  const drain = new StructuredAgentSessionQueuedMessageDrain({
    sessions: new Map([[SESSION, session]]),
    getRecord: (id) => current.store.getRecord(id),
    serialize: (_id, task) => task(),
    conversationFence: () => 1,
    captureSelection: async () => {
      steps += 1
      if (failOnce) {
        failOnce = false
        throw new Error('transient claim failure')
      }
      throw new Error('retry ran')
    },
    wakeDelivery: () => {},
    logger: current.host.deps.logger
  })
  const tracker = new UsageLimitMailHoldTracker({
    host: {
      store: current.store,
      logger: current.host.deps.logger,
      usageLimitAutoContinue: {
        isEnabled: () => false,
        isWorkspaceAsleep: () => false,
        subscribe: () => () => {}
      }
    },
    holds: new UsageLimitAccountHolds(),
    attempts: new Map(),
    now: () => clock,
    onReleased: (id) => {
      lastDrain = drain.scheduleAndWait(id)
      return lastDrain
    }
  })
  session.journal.queuedMessages.adoptWaitingCount(1)
  tracker.reconcile(SESSION, cut)
  await lastDrain?.catch(() => undefined)
  await Promise.resolve()
  expect(steps).toBe(1)

  tracker.reconcile(SESSION, cut)
  await lastDrain?.catch(() => undefined)
  await Promise.resolve()
  expect(steps).toBe(2)
})
