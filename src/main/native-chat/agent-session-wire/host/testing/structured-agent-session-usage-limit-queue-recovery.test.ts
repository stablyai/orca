import { afterEach, expect, it } from 'vitest'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { OrcaRuntimeService } from '../../../../runtime/orca-runtime'
import { OrchestrationDb } from '../../../../runtime/orchestration/db/orchestration-db'
import { usageLimitAccountSources } from '../../../../runtime/agent-session/installation/usage-limit-account-usage'
import type { AutomaticSwitchAdapter } from '../../../../providers/accounts/automatic-switch-adapter'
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
import { appendUsageLimitedTurn } from './structured-agent-session-usage-limited-turn.test-fixture'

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

it('releases mail held by a manual account pick while automatic continue waits', async () => {
  let clock = NOW
  let selected = 'a'
  let floor = 0
  const home = { variable: 'CODEX_HOME' as const, path: '/home/dev/.codex' }
  const adapter: AutomaticSwitchAdapter = {
    provider: 'codex',
    label: 'Codex',
    after: () => 0,
    idle: () => true,
    stateKey: () => 'fixture',
    targetHold: () => undefined,
    switch: async () => undefined
  }
  const current = await createQueuedMessageTestRig({
    now: () => clock,
    restartable: true,
    accountKey: () => selected,
    acquiredAccountHome: () => home,
    attach: { accountHome: home },
    usageLimitAutoContinue: {
      accountWitness: () => selected,
      launchAccountId: () => selected,
      manualSwitchAt: () => floor,
      isEnabled: () => true,
      isAccountSwitchingEnabled: () => false,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {},
      automaticSwitchAdapters: new Map([['codex', adapter]])
    }
  })
  rig = current
  const { host, store } = current
  host.deps.launchAccountHome = async () => home
  await eventually(() =>
    expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  await host.setSessionTabVisibility(SESSION, true)
  const { journal } = await host.conversation(SESSION)
  await appendUsageLimitedTurn(journal, {
    fence: store.getRecord(SESSION)!.lease.runtimeFence,
    resetsAt: NOW + 3_600_000
  })

  selected = 'b'
  floor = NOW + 1_000
  clock = NOW + 1_000
  await host.usageLimitContinue.tick()
  const mail = await current.send('check the build', 'queue-if-active', {
    internal: true,
    from: {
      kind: 'agent',
      senders: [],
      orchestration: { message: 'mail-notice', mailbox: 'fixture', dispatchId: null, messages: [] }
    }
  }).result
  if (!mail.ok || !('queued' in mail.value)) {
    throw new Error('Expected mail to queue behind the failed turn')
  }
  const cardId = mail.value.queued.messageId
  expect(journal.queuedMessages.releasedMailTurn).toBeUndefined()

  clock = NOW + 30_000
  await host.usageLimitContinue.tick()
  expect(journal.queuedMessages.releasedMailTurn).toBe(
    agentJournalItemKey({ provider: 'orca', clientMessageId: 'usage-limited' })
  )
  await eventually(async () => expect((await current.handoff(cardId))?.handedOverAt).toBeDefined())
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
