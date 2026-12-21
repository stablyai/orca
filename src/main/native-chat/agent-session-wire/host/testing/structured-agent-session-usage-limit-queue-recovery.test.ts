import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import * as account from '../../../../codex/structured/launch/codex-refill-login'
import { mkdtempDisposableSync, mkdirSync, writeFileSync } from 'node:fs'
import * as environment from '../../../../../shared/app-lifecycle/app-environment'
import * as stateDb from '../../../../codex/history/index/codex-state-db-off-main'
import * as backfill from '../../../../rate-limits/providers/codex/codex-app-server-spawn'
import { RateLimitService } from '../../../../rate-limits/service/rate-limit-service'
import { noteCodexReset } from '../../../../codex/structured/catalog/codex-refill-events'
import { CodexUsageLimits } from '../../../../codex/structured/catalog/codex-usage-limits'
import { requestCodexBackendUsage } from '../../../../rate-limits/providers/codex/codex-backend-usage-client'
import { basename, join } from 'node:path'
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

async function savedCodexChat() {
  let clock = NOW
  const root = mkdtempDisposableSync(join(tmpdir(), 'usage-limit-'))
  const env = vi.spyOn(environment, 'getAppEnvironment').mockReturnValue({
    ...environment.getAppEnvironment(),
    getPath: () => root.path
  })
  const accountId = basename(root.path)
  const home = {
    variable: 'CODEX_HOME' as const,
    path: join(root.path, 'codex-accounts', accountId, 'home')
  }
  mkdirSync(home.path, { recursive: true })
  const signIn = (email: string) => {
    const profile = Buffer.from(JSON.stringify({ email })).toString('base64url')
    writeFileSync(
      join(home.path, 'auth.json'),
      JSON.stringify({
        tokens: { account_id: 'test-provider', id_token: `fixture.${profile}.test` }
      })
    )
  }
  signIn('user@example.test')
  writeFileSync(join(home.path, '.orca-managed-home'), accountId)
  const state = vi
    .spyOn(stateDb, 'readCodexStateDbBackfillPendingStateOffMain')
    .mockResolvedValue('pending')
  const backend = vi.spyOn(backfill, 'readCodexUsageDuringStateDbBackfill')
  const service = new RateLimitService()
  onTestFinished(() => {
    service.stop()
    backend.mockRestore()
    state.mockRestore()
    env.mockRestore()
    root.remove()
  })
  const slot = { accountId, runtime: 'host' as const, wslDistro: null }
  const settings = {
    nativeChatAutoContinueAfterUsageLimit: true,
    activeCodexManagedAccountId: slot.accountId,
    codexManagedAccounts: [
      {
        id: slot.accountId,
        email: 'user@example.test',
        providerAccountId: 'test-provider',
        workspaceAccountId: 'test-provider',
        managedHomePath: home.path,
        createdAt: 1,
        updatedAt: 1,
        lastAuthenticatedAt: 1
      }
    ]
  }
  const model = 'gpt-5.5'
  const owner = account.codexRefillLogin(settings.codexManagedAccounts[0]!)!
  const target = { kind: 'ready' as const, codexHomePath: home.path, readingAccount: slot }
  service.setCodexHomePathResolver(() => target)
  const sources = usageLimitAccountSources({
    rateLimits: () => service,
    settings: () => settings,
    shellEnvironment: async () => ({}),
    shellEnvironmentRevision: () => 1,
    claudeLaunchEnv: () => ({})
  })
  rig = await createQueuedMessageTestRig({
    now: () => clock,
    restartable: true,
    probeOwner: async () => ({ outcome: 'pid-absent' }),
    acquiredAccountHome: () => home,
    accountKey: () => slot.accountId,
    hostDeps: { launchAccountHome: async () => home },
    usageLimitAutoContinue: {
      isEnabled: () => true,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {},
      ...sources
    }
  })
  const { host, store } = rig
  await eventually(() =>
    expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  const fields = { key: 'model' as const, value: model }
  await host.setOption(QUEUED_RIG_CALLER, {
    envelope: rig.envelope(fields, 'agentSession.setOption', hostTestOperationId()),
    ...fields
  })
  await store.setSessionTabVisibility(SESSION, true)
  const { journal } = await host.conversation(SESSION)
  const reports = new CodexUsageLimits(
    () => NOW,
    false,
    () => ({ ...owner, model })
  )
  reports.observe('notification:account/rateLimits/updated', {
    rateLimits: {
      limitId: 'codex',
      primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: NOW / 1000 + 3600 },
      secondary: { usedPercent: 100, windowDurationMins: 10080, resetsAt: NOW / 1000 + 86400 }
    }
  })
  await appendFailedTurn(
    journal,
    {
      fence: store.getRecord(SESSION)!.lease.runtimeFence,
      name: 'limited'
    },
    reports.failure({ error: { codexErrorInfo: 'usageLimitExceeded' } })!
  )
  const read = async (
    sessionReset: number,
    weeklyReset = 604830,
    refresh?: { first: number; next: number }
  ) => {
    clock += 60_000
    const time = vi.spyOn(Date, 'now').mockReturnValue(clock)
    try {
      const result = (weekly: number) =>
        requestCodexBackendUsage(
          async () =>
            Response.json({
              plan_type: 'plus',
              rate_limit: {
                primary_window: {
                  used_percent: 1,
                  limit_window_seconds: 18000,
                  reset_at: NOW / 1000 + sessionReset
                },
                secondary_window: {
                  used_percent: weekly,
                  limit_window_seconds: 604800,
                  reset_at: NOW / 1000 + weeklyReset
                }
              }
            }),
          {},
          new AbortController().signal
        )
      let queued: Promise<unknown> | undefined
      if (refresh) {
        backend.mockImplementationOnce(async () => {
          queued = service.refreshCodexForUser()
          return (await result(refresh.first))!
        })
      }
      backend.mockImplementationOnce(async () => (await result(refresh?.next ?? 0))!)
      await service.refreshCodexForTarget()
      await queued
    } finally {
      time.mockRestore()
    }
  }
  const pass = async (...args: Parameters<typeof read>) => {
    await read(...args)
    await host.usageLimitContinue.tick()
    return (await journal.reads.pendingSubmissions()).filter(({ origin }) => origin === 'host')
  }
  return {
    host,
    journal,
    pass,
    owner,
    model,
    signIn,
    now: () => clock,
    current: rig,
    read,
    service,
    backend,
    target
  }
}

it('blocks early continuation as soon as a verified 429 arrives, before the refresh publishes', async () => {
  const { host, journal, read, service, backend, target, now } = await savedCodexChat()
  await read(18030)
  using _time = vi.spyOn(Date, 'now').mockReturnValue(now() + 1000)
  const observed = Promise.withResolvers<void>()
  const publish = Promise.withResolvers<void>()
  backend.mockImplementationOnce(async () => {
    // Hold the final home check between the verified fetch and publication.
    service.setCodexHomePathResolver(async () => {
      observed.resolve()
      await publish.promise
      return target
    })
    return (await requestCodexBackendUsage(
      async () => new Response(null, { status: 429, headers: { 'Retry-After': '900' } }),
      {},
      new AbortController().signal
    ))!
  })
  const refresh = service.refreshCodexForUser()
  try {
    await observed.promise
    await host.usageLimitContinue.tick()
    expect(await journal.reads.pendingSubmissions()).toEqual([])
  } finally {
    publish.resolve()
    await refresh
  }
})

it('keeps a weekly refusal when the same login queues a refresh before the refusal settles', async () => {
  const { pass } = await savedCodexChat()
  expect(await pass(18030, 604830, { first: 100, next: 0 })).toEqual([])
  expect(await pass(18030, 604890)).toHaveLength(1)
})

it('uses a confirmed zero followed by a queued fresh reading of the same weekly window', async () => {
  const { pass, owner } = await savedCodexChat()
  noteCodexReset(owner.login, NOW + 30_000)
  expect(await pass(18030, 86400, { first: 0, next: 1 })).toHaveLength(1)
})

it('keeps cancellation across a restart that rejects the queued refill as undelivered', async () => {
  const { host, journal, pass, current } = await savedCodexChat()
  const cut = (await journal.reads.usageLimitCut())!
  const write = journal.write.bind(journal)
  journal.write = async (op, prepare) => {
    const result = await write(op, prepare)
    if (op.kind === 'send-admission') {
      host.stopDelivery()
    }
    return result
  }
  expect(await pass(18030)).toHaveLength(1)
  await host.usageLimitContinue.cancel({
    sessionId: SESSION,
    turnItemId: cut.turnItemId,
    resetsAt: NOW + 86_400_000
  })
  await current.crashRestartHostFromDisk()
  await current.host.conversation(SESSION)
  expect(await current.host.readUsageLimitContinue(SESSION)).toMatchObject({ state: 'cancelled' })
})

it('continues once when both rejected Codex windows restart early on the same saved account', async () => {
  const { pass, journal, signIn, owner, model, now } = await savedCodexChat()
  expect(await pass(3600)).toEqual([])
  const write = journal.write.bind(journal)
  let swapped = false
  journal.write = async (operation, prepare) => {
    if (operation.kind === 'send-admission') {
      if (!swapped) {
        swapped = true
        signIn('replacement@example.test')
      } else {
        // A sibling chat was refused again, without a reported deadline.
        const sibling = new CodexUsageLimits(now, false, () => ({ ...owner, model }))
        sibling.observe('notification:account/rateLimits/updated', {
          rateLimits: {
            limitId: 'codex',
            secondary: { usedPercent: 100, windowDurationMins: 10080, resetsAt: null }
          }
        })
        sibling.failure({ error: { codexErrorInfo: 'usageLimitExceeded' } })
      }
    }
    return write(operation, prepare)
  }
  expect(await pass(18030)).toEqual([])
  signIn('user@example.test')
  expect(await pass(18030)).toEqual([])
  journal.write = write
  const sent = await pass(18030, 604990)
  expect(sent).toHaveLength(1)
  expect((await pass(18030, 604990)).map((row) => row.clientMessageId)).toEqual([
    sent[0]!.clientMessageId
  ])
})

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
