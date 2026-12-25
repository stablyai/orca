import { afterEach, expect, it } from 'vitest'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  agentSessionFailureFact,
  type AgentSessionFailureFact
} from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentJournalSubmissionKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentMessageSource } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { usageLimitAccountSources } from '../../../../runtime/agent-session/installation/usage-limit-account-usage'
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
import { structuredAgentSessionCompactBody } from '../../operations/structured-agent-session-command-turn'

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

const MAIL_SOURCE: AgentMessageSource = {
  kind: 'agent',
  senders: [],
  orchestration: { message: 'mail-notice', mailbox: 'fixture', dispatchId: null, messages: [] }
}

const TASK_SOURCE: AgentMessageSource = {
  kind: 'agent',
  senders: [],
  orchestration: { message: 'task', runId: 'run-1', taskId: 'task-1', dispatchId: 'dispatch-1' }
}

const AGENT_TASK: RigSendOptions = { internal: true, from: TASK_SOURCE }

it('runs a coordinator Task brief after a failed usage-limited turn once quota is released', async () => {
  const { current, journal, pass, rest, setEnabled } = await relaunchedChat()
  setEnabled(false)
  await journal.queuedMessages.insert({
    messageId: 'draft',
    body: hostTestMessage('follow up')
  })
  const task = await current.send('new follow-up brief', 'queue-if-active', AGENT_TASK).result
  if (!task.ok || !('queued' in task.value)) {
    throw new Error('Expected the Task brief to queue behind the limited turn')
  }
  const card = task.value.queued.messageId
  expect(await current.queuePause()).toEqual({ reason: 'failed' })
  await rest()
  expect(await pass(5_000, reading(0, NOW + 5_000))).toEqual([])
  expect(await pass(20_000, reading(0, NOW + 20_000))).toEqual([])
  await eventually(async () => expect((await current.handoff(card))?.handedOverAt).toBeDefined())
  expect(await journal.queuedMessages.get('draft')).toMatchObject({
    state: 'waiting',
    unattended: false
  })
})

it('delivers a coordinator Task brief directly once the quota release is active', async () => {
  const { current, setEnabled, pass } = await relaunchedChat()
  setEnabled(false)
  expect(await pass(5_000, reading(0, NOW + 5_000))).toEqual([])
  expect(await pass(20_000, reading(0, NOW + 20_000))).toEqual([])
  const task = current.send('new follow-up brief', 'queue-if-active', AGENT_TASK)
  expect(await task.result).toMatchObject({ ok: true })
  await eventually(() =>
    expect(current.dispatch.mock.calls.map(([call]) => call.clientMessageId)).toEqual([task.id])
  )
})

it('keeps a queued Task brief held after an ordinary provider failure', async () => {
  const { current, journal, fence } = await autoContinueChat()
  await appendFailedTurn(
    journal,
    { fence: fence(), name: 'provider-failed' },
    agentSessionFailureFact('providerResponseFailed')
  )
  expect(await journal.queuedMessages.pauses()).toMatchObject([
    { reason: 'failed', mailRuns: true }
  ])
  await journal.queuedMessages.insert({
    messageId: 'task',
    body: { ...hostTestMessage('task work'), from: TASK_SOURCE }
  })
  await journal.queuedMessages.insert({
    messageId: 'mail',
    body: { ...hostTestMessage('mail work'), from: MAIL_SOURCE }
  })
  await eventually(async () => expect((await current.handoff('mail'))?.handedOverAt).toBeDefined())
  expect(await current.handoff('task')).toBeUndefined()
  expect(await journal.queuedMessages.get('task')).toMatchObject({ state: 'waiting' })
})

it('keeps a queued Task brief held after a limited /compact with no cut', async () => {
  const { current, journal, failedCompact } = await autoContinueChat()
  await failedCompact()
  expect(await journal.queuedMessages.pauses()).toMatchObject([
    { reason: 'failed', mailRuns: true, usageLimit: true }
  ])
  await journal.queuedMessages.insert({
    messageId: 'task',
    body: { ...hostTestMessage('task work'), from: TASK_SOURCE }
  })
  await journal.queuedMessages.insert({
    messageId: 'mail',
    body: { ...hostTestMessage('mail work'), from: MAIL_SOURCE }
  })
  await eventually(async () => expect((await current.handoff('mail'))?.handedOverAt).toBeDefined())
  expect(await current.handoff('task')).toBeUndefined()
  expect(await journal.queuedMessages.get('task')).toMatchObject({ state: 'waiting' })
})

it('does not release a stored agent card whose orchestration kind this build does not know', async () => {
  const { current, journal, pass, rest, setEnabled } = await relaunchedChat()
  setEnabled(false)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a card stored by a newer build can carry an orchestration kind this build's types do not know; the test stores that raw shape.
  const unknown = {
    kind: 'agent',
    senders: [],
    orchestration: { message: 'future-kind' }
  } as unknown as AgentMessageSource
  await journal.queuedMessages.insert({
    messageId: 'future-kind',
    body: { ...hostTestMessage('future work'), from: unknown }
  })
  await journal.queuedMessages.insert({
    messageId: 'mail',
    body: { ...hostTestMessage('mail work'), from: MAIL_SOURCE }
  })
  await rest()
  expect(await pass(5_000, reading(0, NOW + 5_000))).toEqual([])
  expect(await pass(20_000, reading(0, NOW + 20_000))).toEqual([])
  await eventually(async () => expect(await current.handoff('mail')).toBeDefined())
  expect(await current.handoff('future-kind')).toBeUndefined()
  expect(await journal.queuedMessages.get('future-kind')).toMatchObject({ state: 'waiting' })
})

/** A ready, visible chat with automatic continue on, whose journal a case writes turns into. */
async function autoContinueChat(superseded = false) {
  let clock = NOW
  const current = await createQueuedMessageTestRig({
    now: () => clock,
    restartable: true,
    usageLimitAutoContinue: {
      isEnabled: () => true,
      isSupersededRun: () => superseded,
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
