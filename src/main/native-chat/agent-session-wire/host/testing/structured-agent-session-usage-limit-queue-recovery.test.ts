import { afterEach, expect, it } from 'vitest'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { OrcaRuntimeService } from '../../../../runtime/orca-runtime'
import { OrchestrationDb } from '../../../../runtime/orchestration/db/orchestration-db'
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
  at: number,
  turnId = 'completed-continue'
) {
  await current.settleAccepted(id, turnId)
  await journal.appendItem(
    { provider: 'codex', threadId: THREAD, turnId, ordinal: 0 },
    {
      kind: 'turn',
      turnId,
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
  const run = db.runs.createRun({
    objective: 'x',
    coordinatorHandle: null,
    coordinatorPaneKey: null
  })
  const heldBrief = async () => {
    const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
      taskSpec: 'follow up',
      taskRunId: run.id,
      creator: { kind: 'terminal', handle: 'term_coordinator' },
      maxDepth: 3,
      startOptions: {},
      runtimeEpoch: 'epoch'
    })
    db.workerDispatches.markWorkerStartUnknown(dispatch.id, 'turn_start_unobserved', 'queued')
    return { dispatchId: dispatch.id, card: await queuedBrief(current, dispatch.id) }
  }
  try {
    const abandoned = await heldBrief()
    const stopped = await heldBrief()
    const live = await heldBrief()
    db.workerAbandonment.abandonWorkerDispatch(abandoned.dispatchId, 'epoch')
    db.workerStops.beginWorkerStop(stopped.dispatchId, 'epoch')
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

function mailNotice(): RigSendOptions {
  return {
    internal: true,
    from: {
      kind: 'agent',
      senders: [],
      orchestration: { message: 'mail-notice', mailbox: 'fixture', dispatchId: null, messages: [] }
    }
  }
}

async function manualPickChat({
  sessionId = SESSION,
  reset = NOW + 3_600_000,
  switchingOn = false
}: {
  sessionId?: string
  reset?: number | null
  switchingOn?: boolean
} = {}) {
  let clock = NOW
  let selected = 'a'
  let floor = 0
  let autoSwitch = switchingOn
  let homePath = join(tmpdir(), 'orca-manual-pick-fixture', 'a')
  const nextHome = join(tmpdir(), 'orca-manual-pick-fixture', 'b')
  let readingSource: { home: string; provenance: string } | null = null
  let settings = {}
  let limits: ProviderRateLimits | null = null
  const accountHome = () => ({ variable: 'CODEX_HOME' as const, path: homePath })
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
  const current = await createQueuedMessageTestRig({
    sessionId,
    now: () => clock,
    restartable: true,
    accountKey: () => selected,
    acquiredAccountHome: accountHome,
    attach: { accountHome: accountHome() },
    hostDeps: { launchAccountHome: async () => accountHome() },
    usageLimitAutoContinue: {
      isEnabled: () => true,
      isAutomaticAccountSwitchingOn: () => autoSwitch,
      launchAccountId: () => selected,
      manualSwitchAt: () => floor,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {},
      ...sources
    }
  })
  rig = current
  const ready = () =>
    eventually(() =>
      expect(current.host.collaboratorsForTests().sessions.get(sessionId)?.child?.phase).toBe(
        'ready'
      )
    )
  await ready()
  await current.store.setSessionTabVisibility(sessionId, true)
  const journal = () => current.host.conversation(sessionId).then((s) => s.journal)
  const cutFence = current.store.getRecord(sessionId)!.lease.runtimeFence
  await appendUsageLimitedTurn(await journal(), { fence: cutFence, resetsAt: reset })

  const queueAgent = async (text: string, options: RigSendOptions): Promise<string> => {
    const sent = await current.send(text, 'queue-if-active', { ...options, sessionId }).result
    if (!sent.ok || !('queued' in sent.value)) {
      throw new Error(`Expected ${text} to queue behind the limited turn`)
    }
    return sent.value.queued.messageId
  }

  const rest = () => {
    const { lifetime } = current.host.collaboratorsForTests()
    return current.host.serialize(sessionId, () =>
      lifetime.stopAgent(sessionId, { cause: 'evict', resting: true })
    )
  }

  return {
    current,
    journal,
    queueAgent,
    rest,
    pickB: async (offset: number) => {
      selected = 'b'
      homePath = nextHome
      floor = NOW + offset
      readingSource = { home: nextHome, provenance: 'fixture' }
      settings = {}
      await rest()
    },
    setSwitchingOn: (next: boolean) => {
      autoSwitch = next
      settings = {}
    },
    pass: async (offset: number, next: ProviderRateLimits | null) => {
      clock = NOW + offset
      limits = next
      await current.host.usageLimitContinue.tick()
      return ((await (await journal()).reads.pendingSubmissions()) ?? []).filter(
        ({ origin, queuedMessageId }) => origin === 'host' && queuedMessageId === null
      )
    }
  }
}

it('releases held mail and task briefs after a manual pick only when automatic switching is off', async () => {
  const { current, journal, pickB, queueAgent, setSwitchingOn, pass } = await manualPickChat({
    switchingOn: true
  })
  const j = await journal()
  await j.queuedMessages.insert({ messageId: 'draft', body: hostTestMessage('my draft') })
  const mailCard = await queueAgent('check the build', mailNotice())
  const briefCard = await queueAgent('follow up', taskBrief())

  await pickB(1_000)
  expect(await pass(1_000, reading(0, NOW + 1_000))).toEqual([])
  expect(await pass(20_000, reading(0, NOW + 20_000))).toEqual([])
  expect(j.queuedMessages.releasedMailTurn).toBeUndefined()
  expect(await current.handoff(mailCard)).toBeUndefined()
  expect(await current.handoff(briefCard)).toBeUndefined()
  expect(await j.queuedMessages.get('draft')).toMatchObject({ state: 'waiting' })

  setSwitchingOn(false)
  expect(await pass(20_000, reading(0, NOW + 20_000))).toEqual([])
  await eventually(async () =>
    expect((await current.handoff(mailCard))?.handedOverAt).toBeDefined()
  )
  expect(
    (await j.reads.pendingSubmissions()).filter(
      ({ origin, queuedMessageId }) => origin === 'host' && queuedMessageId === null
    )
  ).toEqual([])
  const fence = () => current.store.getRecord(SESSION)!.lease.runtimeFence
  await completeContinue(
    { current, journal: j, fence },
    await current.handoffId(mailCard),
    NOW + 20_001,
    'completed-mail'
  )
  await eventually(async () =>
    expect((await current.handoff(briefCard))?.handedOverAt).toBeDefined()
  )
  await completeContinue(
    { current, journal: j, fence },
    await current.handoffId(briefCard),
    NOW + 20_002,
    'completed-brief'
  )
  expect(await j.queuedMessages.pauses()).toMatchObject([{ messageIds: ['draft'] }])
  expect(await j.queuedMessages.get('draft')).toMatchObject({ state: 'waiting' })
})

it('holds mail again when a released mail turn hits a limit on the picked account, including after restart', async () => {
  const { current, journal, pickB, queueAgent, rest, pass } = await manualPickChat()
  const mail1 = await queueAgent('first mail', mailNotice())

  await pickB(1_000)
  expect(await pass(1_000, reading(0, NOW + 1_000))).toEqual([])
  expect(await pass(20_000, reading(0, NOW + 20_000))).toEqual([])
  await eventually(async () => expect((await current.handoff(mail1))?.handedOverAt).toBeDefined())
  const mail1Id = await current.handoffId(mail1)
  const j = await journal()
  const mail1Fence = current.store.getRecord(SESSION)!.lease.runtimeFence
  expect(current.store.getRecord(SESSION)?.launchedAccount?.accountId).toBe('b')
  await current.settleAccepted(mail1Id, 'mail-1')
  await j.appendLifecycleBatch({
    settlementId: 'mail-limited',
    fence: mail1Fence,
    mutations: [
      {
        kind: 'item',
        itemId: agentJournalItemKey({ provider: 'orca', clientMessageId: 'mail-limited' }),
        body: {
          kind: 'turn',
          turnId: 'mail-limited',
          providerTurnId: 'mail-limited',
          state: 'completed',
          outcome: 'failure',
          startedAt: NOW + 20_001,
          completedAt: NOW + 20_001,
          userItemId: agentJournalSubmissionKey(mail1Id)
        },
        turnScope: AGENT_JOURNAL_THREAD_SCOPE
      },
      {
        kind: 'item',
        itemId: agentJournalItemKey({ provider: 'orca', clientMessageId: 'mail-limited-limit' }),
        body: {
          kind: 'status',
          ...agentSessionFailureWords(
            agentSessionFailureFact('usageLimitReached', {
              usageLimit: { resetsAt: NOW + 7_200_000 }
            }),
            { surface: 'row' }
          )
        },
        turnScope: {
          kind: 'turn',
          turnItemId: agentJournalItemKey({ provider: 'orca', clientMessageId: 'mail-limited' })
        }
      }
    ]
  })
  expect(await j.reads.usageLimitCut()).toMatchObject({
    turnItemId: agentJournalItemKey({ provider: 'orca', clientMessageId: 'mail-limited' }),
    resetsAt: NOW + 7_200_000
  })
  const mail2 = await queueAgent('second mail', mailNotice())
  await rest()

  expect(await pass(40_000, reading(0, NOW + 40_000))).toEqual([])
  expect(j.queuedMessages.releasedMailTurn).toBeUndefined()
  expect(await current.handoff(mail2)).toBeUndefined()
  expect(await j.queuedMessages.get(mail2)).toMatchObject({ state: 'waiting' })

  current.host.usageLimitContinue.dispose()
  await current.crashRestartHostFromDisk()
  await current.store.setSessionTabVisibility(SESSION, true)
  expect(await pass(60_000, reading(0, NOW + 60_000))).toEqual([])
  expect((await journal()).queuedMessages.releasedMailTurn).toBeUndefined()
  expect(await current.handoff(mail2)).toBeUndefined()
  expect(await (await journal()).queuedMessages.get(mail2)).toMatchObject({ state: 'waiting' })
})

it('does not treat a manual pick on a resetless limit as a passed group wait', async () => {
  const groupSession = 'bot-group-member-pick'
  const { current, journal, pickB, queueAgent, setSwitchingOn, pass } = await manualPickChat({
    sessionId: groupSession,
    reset: null,
    switchingOn: true
  })
  const mailCard = await queueAgent('group follow-up', mailNotice())

  await pickB(1_000)
  expect(await pass(1_000, reading(0, NOW + 1_000))).toEqual([])
  expect(await pass(11 * 60_000, reading(0, NOW + 11 * 60_000))).toEqual([])
  expect((await journal()).queuedMessages.releasedMailTurn).toBeUndefined()
  expect(await current.handoff(mailCard)).toBeUndefined()

  setSwitchingOn(false)
  expect(await pass(11 * 60_000, reading(0, NOW + 11 * 60_000))).toEqual([])
  await eventually(async () =>
    expect((await current.handoff(mailCard))?.handedOverAt).toBeDefined()
  )
})
