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
import { mapCodexRpcRateLimits } from '../../../../rate-limits/providers/codex/codex-rpc-rate-limit-mapper'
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

it.each(['codex', 'fable', 'sonnet'] as const)(
  'offers a manual %s retry on a matching refill without moving the automatic deadline',
  async (model) => {
    const claude = model !== 'codex'
    const home = { variable: claude ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME', path: '/test/managed' }
    const account = { runtime: 'host' as const, wslDistro: null, accountId: 'first' }
    const quota = (used: number, at: number): ProviderRateLimits => {
      const snapshot = reading(used, at)
      if (!claude) {
        return snapshot
      }
      return model === 'fable'
        ? { ...snapshot, provider: 'claude', fableWeekly: snapshot.weekly, weekly: null }
        : { ...snapshot, provider: 'claude', fableWeekly: reading(100, at).weekly }
    }
    const fresh = {
      ...quota(0, NOW + 1_000),
      usageMetadata: { readingAccount: account }
    }
    let limits: ProviderRateLimits = { ...fresh, ...quota(100, NOW) }
    let witness = 'original'
    rig = await createQueuedMessageTestRig({
      agent: claude ? 'claude' : undefined,
      attach: {
        accountHome: home,
        ...(claude && {
          options: { model: model === 'sonnet' ? 'claude-sonnet-4-6' : 'claude-fable-5-2' }
        })
      },
      now: () => NOW + 30_000,
      accountKey: () => account.accountId,
      acquiredAccountHome: () => home,
      usageLimitAutoContinue: {
        isEnabled: () => true,
        isWorkspaceAsleep: () => false,
        subscribe: () => () => {},
        accountWitness: () => witness,
        accountUsage: async () => ({
          scope: 'host',
          account: { key: account.accountId, read: () => limits, refresh: () => false }
        })
      }
    })
    const { host, store } = rig
    await eventually(() =>
      expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
    )
    let seen: ReturnType<typeof host.readStatusSummary>
    host.subscribeStatus({
      id: 'chat',
      emit: (event) => {
        if (event.type === 'status' && event.session.sessionId === SESSION) {
          seen = event.session
        }
      }
    })
    await host.setSessionTabVisibility(SESSION, true)
    const { journal } = await host.conversation(SESSION)
    await appendFailedTurn(
      journal,
      { fence: store.getRecord(SESSION)!.lease.runtimeFence, name: 'limited' },
      agentSessionFailureFact('usageLimitReached', {
        usageLimit: {
          blockers: [
            claude
              ? {
                  provider: 'claude',
                  scope: model === 'fable' ? 'fableWeekly' : '7d',
                  resetsAt: RESET
                }
              : { provider: 'codex', scope: 'window', minutes: 10_080, resetsAt: RESET }
          ]
        }
      })
    )
    const published = () => seen?.usageLimitContinue
    await host.usageLimitContinue.tick()
    await eventually(() =>
      expect(published()).toMatchObject({ state: 'scheduled', resetsAt: RESET })
    )
    const waiting = published()
    expect(waiting).not.toHaveProperty('manualReady')
    const window = reading(0, NOW).weekly!
    const expired = { ...window, resetsAt: NOW }
    const daily = mapCodexRpcRateLimits({
      rateLimits: {
        secondary: { usedPercent: 0, windowDurationMins: 1_440, resetsAt: RESET / 1_000 }
      }
    })
    for (const unproven of [
      { ...daily, updatedAt: fresh.updatedAt, usageMetadata: fresh.usageMetadata },
      { ...fresh, weekly: expired, fableWeekly: expired },
      { ...fresh, updatedAt: NOW },
      { ...fresh, status: 'error' as const },
      { ...fresh, ...quota(98, NOW + 500) },
      { ...fresh, usageMetadata: { readingAccount: { ...account, accountId: 'other' } } },
      { ...fresh, usageMetadata: { ...fresh.usageMetadata, source: 'live-session' as const } },
      { ...fresh, usageMetadata: { ...fresh.usageMetadata, retryAtMs: RESET } },
      { ...fresh, weekly: null, fableWeekly: null, session: { ...window, windowMinutes: 300 } },
      { ...fresh, session: { ...window, windowMinutes: 300, usedPercent: 100 } }
    ]) {
      limits = unproven
      await host.usageLimitContinue.tick()
      expect(await host.readUsageLimitContinue(SESSION)).toEqual(waiting)
    }
    limits = fresh
    await host.usageLimitContinue.tick()
    await eventually(() => expect(published()).toEqual({ ...waiting, manualReady: true }))
    expect(await journal.reads.pendingSubmissions()).toEqual([])
    witness = 'replaced'
    expect(await host.readUsageLimitContinue(SESSION)).toEqual(waiting)
    limits = { ...fresh, ...quota(100, NOW + 2_000) }
    await host.usageLimitContinue.tick()
    await eventually(() => expect(published()).toEqual(waiting))
    limits = fresh
    await host.usageLimitContinue.tick()
    expect(await host.readUsageLimitContinue(SESSION)).toEqual(waiting)
  }
)

it.each([true, false])(
  'orders manual refill readings for the original account across switches (auto: %s)',
  async (enabled) => {
    const home = (id: string) => ({ variable: 'CODEX_HOME', path: `/test/${id}` })
    let selected = 'a'
    let limits: ProviderRateLimits | null = null
    rig = await createQueuedMessageTestRig({
      now: () => NOW + 50_000,
      accountKey: () => 'a',
      acquiredAccountHome: () => home('a'),
      attach: { accountHome: home('a') },
      usageLimitAutoContinue: {
        isEnabled: () => enabled,
        isWorkspaceAsleep: () => false,
        subscribe: () => () => {},
        accountWitness: () => selected,
        accountUsage: async () => ({
          scope: selected,
          account: { key: selected, read: () => limits, refresh: () => false }
        })
      }
    })
    const { host, store } = rig
    host.deps.launchAccountHome = async () => home(selected)
    await eventually(() =>
      expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
    )
    await host.setSessionTabVisibility(SESSION, true)
    const { journal } = await host.conversation(SESSION)
    await appendFailedTurn(
      journal,
      { fence: store.getRecord(SESSION)!.lease.runtimeFence, name: 'limited' },
      agentSessionFailureFact('usageLimitReached', {
        usageLimit: {
          blockers: [{ provider: 'codex', scope: 'window', minutes: 10_080, resetsAt: RESET }]
        }
      })
    )
    const ready = async (accountId: string, seconds: number, used: number) => {
      limits = {
        ...reading(used, NOW + seconds * 1_000),
        usageMetadata: { readingAccount: { runtime: 'host', wslDistro: null, accountId } }
      }
      await host.usageLimitContinue.tick()
      return (await host.readUsageLimitContinue(SESSION))?.manualReady === true
    }
    expect(await ready('a', 10, 0)).toBe(true)
    expect(await ready('b', 28, 100)).toBe(false)
    expect.soft(await ready('a', 20, 0)).toBe(true)
    expect(await ready('a', 25, 100)).toBe(false)
    selected = 'b'
    expect(await ready('b', 42, 100)).toBe(false)
    selected = 'a'
    expect.soft(await ready('a', 10, 0)).toBe(false)
    expect(await ready('a', 39, 0)).toBe(true)
    expect(await journal.reads.pendingSubmissions()).toEqual([])
  }
)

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
