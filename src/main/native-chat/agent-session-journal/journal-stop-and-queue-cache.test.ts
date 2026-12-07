import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { claudeProviderHandle } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionSendBodyFingerprint } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  closeTestAgentSessionRecordStores,
  openTestAgentSessionDatabase,
  openTestAgentSessionRecordStore
} from '../../runtime/agent-session/records/agent-session-record-store-test-harness'
import type { AgentSessionRecordStore } from '../../runtime/agent-session/records/agent-session-record-store'
import { StructuredAgentSessionQueuedMessageDrain } from '../agent-session-wire/delivery/structured-agent-session-queued-messages'
import { createStructuredAgentSessionStatusReader } from '../agent-session-wire/observations/structured-agent-session-status-reader'
import { captureHostStructuredAgentSessionWork } from '../agent-session-wire/observations/structured-agent-session-read-work'
import type { StructuredAgentSessionHostSession } from '../agent-session-wire/host/structured-agent-session-host-types'
import { SqlAgentSessionJournal } from './journal-sql-store'
import { describeJournalReaderOperation } from './journal-sql-reader-requests'

const BASE_TIME = 1_800_000_000_000
const SESSION_ID = 'chat-m2-equivalence'
const WORKSPACE_ID = 'workspace-1'

const roots: string[] = []
const openJournals: SqlAgentSessionJournal[] = []

afterEach(async () => {
  await Promise.allSettled(openJournals.splice(0).map((journal) => journal.close()))
  await closeTestAgentSessionRecordStores()
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

async function createLiveRecord(store: AgentSessionRecordStore, sessionId: string) {
  const reserved = await store.reserveOwner({
    sessionId,
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: WORKSPACE_ID,
      workspaceKind: 'git-worktree'
    },
    provider: 'claude',
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/home/dev/.claude' },
    expectedFence: null,
    spawnToken: 'spawn-1',
    claimKeyId: 'key-1',
    handoffOperationId: null,
    probe: { outcome: 'reservation-unused' },
    operation: {
      callerKey: 'client-1',
      operationId: `${BASE_TIME}-${'1'.repeat(32)}`,
      fingerprint: 'fp-1'
    },
    now: BASE_TIME
  })
  const fence = reserved.record.lease.runtimeFence
  await store.commitProcessIdentity({
    sessionId,
    fence,
    process: { hostId: 'local', pid: 4001, processStartTimeMs: BASE_TIME, spawnToken: 'spawn-1' },
    now: BASE_TIME
  })
  return store.proveOwner({
    sessionId,
    fence,
    link: {
      linkId: 'link-1',
      handle: claudeProviderHandle('provider-1', null),
      origin: 'created',
      mintedAtFence: fence,
      observedAt: BASE_TIME
    },
    now: BASE_TIME
  })
}

type StepSummary = {
  step: string
  status: string | null
  stop: unknown
  awaitsApproval: boolean
  awaitsBlockingQuestion: boolean
  turnOutcome: unknown
  firstInputSubmissionKey: string | null
  stopping: boolean
  claimedCount: number
}

type RunResult = {
  summaries: StepSummary[]
  items: unknown[]
  reopenedItems: unknown[]
  reopenedSummary: StepSummary
  reopenedWaitingCount: number | undefined
  claimedBodies: unknown[]
}

async function runScriptedSession(mode: 'cached' | 'uncached'): Promise<RunResult> {
  const root = await mkdtemp(join(tmpdir(), `orca-m2-${mode}-`))
  roots.push(root)
  let clock = BASE_TIME
  const tick = (ms = 100) => {
    clock += ms
    return clock
  }

  const store = await openTestAgentSessionRecordStore(root)
  const record = await createLiveRecord(store, SESSION_ID)
  const fence = record.lease.runtimeFence
  const database = await openTestAgentSessionDatabase(root)
  const identity = {
    sessionId: SESSION_ID,
    workspaceId: WORKSPACE_ID,
    hostId: 'local',
    agent: 'claude' as const,
    providerHandle: claudeProviderHandle('provider-1', null)
  }

  const openHandle = async () => {
    const journal = await SqlAgentSessionJournal.open({
      database,
      identity,
      now: () => clock
    })
    openJournals.push(journal)
    return journal
  }

  let journal = await openHandle()
  const sessions = new Map<string, StructuredAgentSessionHostSession>()
  const makeHostSession = (
    activeJournal: SqlAgentSessionJournal
  ): StructuredAgentSessionHostSession => ({
    journal: activeJournal,
    params: {
      envelope: {
        sessionId: SESSION_ID,
        clientOperationId: `${BASE_TIME}-${'1'.repeat(32)}`,
        expectedRuntimeFence: fence,
        payloadFingerprint: 'fp-1'
      },
      location: record.location,
      provider: record.provider,
      agent: record.provider,
      accountHome: record.accountHome,
      runtimeKind: 'native'
    },
    child: {
      phase: 'ready',
      generation: 'gen-1',
      fence,
      heldSends: () => new Set<string>()
    }
  })
  sessions.set(SESSION_ID, makeHostSession(journal))

  const logger = {
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: () => {}
  }

  const readStatus = createStructuredAgentSessionStatusReader(
    {
      sessions,
      getConversation: (id) => store.getConversation(id),
      now: () => clock,
      logger
    },
    () => {}
  )

  const claimedBodies: unknown[] = []
  let serializeTail = Promise.resolve()
  const serialize = <T>(_sessionId: string, task: () => Promise<T>): Promise<T> => {
    const next = serializeTail.then(task)
    serializeTail = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  const captureSelection = async (sessionId: string, activeJournal: SqlAgentSessionJournal) => ({
    authority: captureHostStructuredAgentSessionWork({ store, sessions }, sessionId, activeJournal),
    child: {
      fence,
      acquisitionGeneration: 'gen-1',
      ready: true,
      closing: false,
      stopping: false
    },
    steering: { kind: 'other' as const },
    mailJoinsTurn: true
  })

  let wokeCount = 0
  const drain = new StructuredAgentSessionQueuedMessageDrain({
    getRecord: (id) => store.getRecord(id),
    sessions,
    serialize,
    conversationFence: () => fence,
    captureSelection,
    wakeDelivery: () => {
      wokeCount += 1
    },
    logger
  })

  const runDrain = async () => {
    if (mode === 'uncached') {
      const result = await journal.claimAutomaticSubmission(
        { clientMessageId: `auto-${claimedBodies.length + 1}`, fence },
        () => captureSelection(SESSION_ID, journal),
        () => 'owed'
      )
      if (result.kind === 'claimed') {
        claimedBodies.push(result.body)
      }
      return
    }
    const before = wokeCount
    drain.schedule(SESSION_ID)
    await serializeTail
    if (wokeCount > before) {
      const pending = await journal.reads.pendingSubmissions()
      const newest = pending.at(-1)
      const body = newest
        ? await journal.reads.itemBody(`orca:${newest.clientMessageId}`)
        : undefined
      if (body?.kind === 'message') {
        claimedBodies.push(body)
      }
    }
  }

  const verifyCachesAgainstFreshSql = async () => {
    if (mode !== 'cached') {
      return
    }
    const [cachedStop, freshStop, freshCards] = await Promise.all([
      journal.stopMarks.latest(),
      journal.reads.latestStop(),
      journal.queuedMessages.list()
    ])
    expect(cachedStop).toEqual(journal.stopMarks.withCurrentSettlement(freshStop))
    expect(journal.queuedMessages.waitingCount()).toBe(
      freshCards.filter((card) => card.state === 'waiting').length
    )
  }

  const normalizeSubmissionKey = (key: string | null) =>
    key ? key.replace(journal.cursor().epoch, '<epoch>') : null

  const summaries: StepSummary[] = []
  const observe = async (step: string): Promise<StepSummary> => {
    if (mode === 'uncached') {
      journal.stopMarks.invalidate()
    }
    await runDrain()
    if (mode === 'uncached') {
      journal.stopMarks.invalidate()
    }
    await verifyCachesAgainstFreshSql()
    const projection = await readStatus(SESSION_ID, journal)
    expect(projection).not.toBeNull()
    const summary: StepSummary = {
      step,
      status: projection!.state.summary.status,
      stop: projection!.authority?.stop ?? null,
      awaitsApproval: Boolean(projection!.state.summary.awaitsApproval),
      awaitsBlockingQuestion: Boolean(projection!.state.summary.awaitsBlockingQuestion),
      turnOutcome: projection!.state.summary.turnOutcome ?? null,
      firstInputSubmissionKey: normalizeSubmissionKey(projection!.firstInputSubmissionKey),
      stopping: projection!.stopping,
      claimedCount: claimedBodies.length
    }
    summaries.push(summary)
    return summary
  }

  // 1. User submits turn 1 and provider starts streaming + tool call.
  tick()
  const prompt1 = {
    kind: 'message' as const,
    role: 'user' as const,
    blocks: [{ type: 'text' as const, text: 'hello' }]
  }
  await journal.appendSubmission({
    clientMessageId: 'msg-1',
    fence,
    origin: 'client',
    body: prompt1,
    payloadFingerprint: agentSessionSendBodyFingerprint(SESSION_ID, prompt1)
  })
  await journal.resolveDispatch({
    clientMessageId: 'msg-1',
    fence,
    state: 'accepted',
    providerIdentity: { provider: 'claude', sessionId: SESSION_ID, uuid: 'prov-msg-1' }
  })
  const turn1 = await journal.appendItem(
    { provider: 'claude', sessionId: SESSION_ID, uuid: 'turn-1' },
    { kind: 'turn', turnId: 'turn-1', state: 'running', userItemId: 'orca:msg-1' },
    { fence, ownerFence: fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await observe('turn-1-running')

  // Stream assistant text updates.
  for (let i = 1; i <= 3; i += 1) {
    tick()
    await journal.appendItem(
      { provider: 'claude', sessionId: SESSION_ID, uuid: 'assistant-1' },
      {
        kind: 'message',
        role: 'assistant',
        state: 'running',
        blocks: [{ type: 'text', text: `chunk ${i}` }]
      },
      { fence, ownerFence: fence, turnScope: { kind: 'turn', turnItemId: turn1.itemId } }
    )
    await observe(`turn-1-stream-${i}`)
  }

  // Append a tool call and complete it.
  tick()
  await journal.appendItem(
    { provider: 'claude', sessionId: SESSION_ID, uuid: 'tool-1' },
    {
      kind: 'tool-call',
      callId: 'tool-1',
      name: 'read_file',
      input: { path: 'README.md' },
      state: 'running'
    },
    { fence, ownerFence: fence, turnScope: { kind: 'turn', turnItemId: turn1.itemId } }
  )
  await observe('turn-1-tool-running')

  tick()
  await journal.appendItem(
    { provider: 'claude', sessionId: SESSION_ID, uuid: 'tool-1' },
    {
      kind: 'tool-call',
      callId: 'tool-1',
      name: 'read_file',
      input: { path: 'README.md' },
      state: 'completed'
    },
    { fence, ownerFence: fence, turnScope: { kind: 'turn', turnItemId: turn1.itemId } }
  )
  await observe('turn-1-tool-completed')

  // 2. Stop mid-turn, settle, and mark turn interrupted.
  tick()
  await journal.acceptStop({
    event: { reason: 'user-stop', turnId: 'turn-1' },
    fence,
    liveTurnId: 'turn-1'
  })
  const settle = await journal.stopMarks.beginSettle(false)
  await observe('turn-1-stopping')

  tick()
  await journal.appendItem(
    { provider: 'claude', sessionId: SESSION_ID, uuid: 'turn-1' },
    {
      kind: 'turn',
      turnId: 'turn-1',
      state: 'interrupted',
      userItemId: 'orca:msg-1',
      completedAt: clock
    },
    { fence, ownerFence: fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  journal.stopMarks.settled(settle, 'turn-1')
  await observe('turn-1-stopped')

  // 3. Start turn 2, queue a card mid-stream, stream more, finish turn -> card claimed at turn end.
  tick()
  const prompt2 = {
    kind: 'message' as const,
    role: 'user' as const,
    blocks: [{ type: 'text' as const, text: 'second' }]
  }
  await journal.appendSubmission({
    clientMessageId: 'msg-2',
    fence,
    origin: 'client',
    body: prompt2,
    payloadFingerprint: agentSessionSendBodyFingerprint(SESSION_ID, prompt2)
  })
  await journal.resolveDispatch({
    clientMessageId: 'msg-2',
    fence,
    state: 'accepted',
    providerIdentity: { provider: 'claude', sessionId: SESSION_ID, uuid: 'prov-msg-2' }
  })
  const turn2 = await journal.appendItem(
    { provider: 'claude', sessionId: SESSION_ID, uuid: 'turn-2' },
    { kind: 'turn', turnId: 'turn-2', state: 'running', userItemId: 'orca:msg-2' },
    { fence, ownerFence: fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await observe('turn-2-running')

  // Queue a follow-up card mid-stream (must wait until turn 2 ends).
  tick()
  const queuedBody = {
    kind: 'message' as const,
    role: 'user' as const,
    blocks: [{ type: 'text' as const, text: 'queued follow-up' }]
  }
  await journal.queuedMessages.insert({
    messageId: 'queued-1',
    body: queuedBody,
    deliveryMode: 'queue'
  })
  await observe('turn-2-queued-mid-stream')

  tick()
  await journal.appendItem(
    { provider: 'claude', sessionId: SESSION_ID, uuid: 'assistant-2' },
    {
      kind: 'message',
      role: 'assistant',
      state: 'running',
      blocks: [{ type: 'text', text: 'working on second turn' }]
    },
    { fence, ownerFence: fence, turnScope: { kind: 'turn', turnItemId: turn2.itemId } }
  )
  await observe('turn-2-streaming-with-queued')

  // Finish turn 2 -> drain claims queued-1 right at turn end.
  tick()
  await journal.appendItem(
    { provider: 'claude', sessionId: SESSION_ID, uuid: 'assistant-2' },
    {
      kind: 'message',
      role: 'assistant',
      state: 'completed',
      blocks: [{ type: 'text', text: 'working on second turn' }]
    },
    { fence, ownerFence: fence, turnScope: { kind: 'turn', turnItemId: turn2.itemId } }
  )
  await journal.appendItem(
    { provider: 'claude', sessionId: SESSION_ID, uuid: 'turn-2' },
    {
      kind: 'turn',
      turnId: 'turn-2',
      state: 'completed',
      outcome: 'success',
      userItemId: 'orca:msg-2',
      completedAt: clock
    },
    { fence, ownerFence: fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await observe('turn-2-finished-claimed-queued')

  const normalizeItems = (items: readonly { itemId: string; revision: number; body: unknown }[]) =>
    items.map((item) => ({
      // Auto-submitted clientMessageIds use random UUIDs in drain; normalize submission IDs only.
      itemId:
        item.itemId.startsWith('orca:') && !item.itemId.startsWith('orca:msg-')
          ? 'orca:<auto>'
          : item.itemId,
      revision: item.revision,
      body: item.body
    }))

  const beforeClose = await journal.history({ direction: 'tail', limit: 50 })
  expect(beforeClose.result.ok).toBe(true)
  const items = normalizeItems(beforeClose.result.ok ? beforeClose.result.page.items : [])

  // Queue a second card before closing so reopen verifies waitingCount seeding.
  tick()
  await journal.queuedMessages.insert({
    messageId: 'queued-after-reopen',
    body: {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'persisted across reopen' }]
    },
    deliveryMode: 'queue'
  })
  await verifyCachesAgainstFreshSql()

  // 4. Close and reopen the journal.
  await journal.close()
  journal = await openHandle()
  sessions.set(SESSION_ID, makeHostSession(journal))
  const reopenedWaitingCount = journal.queuedMessages.waitingCount()
  await verifyCachesAgainstFreshSql()

  const reopenedHistory = await journal.history({ direction: 'tail', limit: 50 })
  expect(reopenedHistory.result.ok).toBe(true)
  const reopenedItems = normalizeItems(
    reopenedHistory.result.ok ? reopenedHistory.result.page.items : []
  )
  const reopenedProjection = await readStatus(SESSION_ID, journal)
  expect(reopenedProjection).not.toBeNull()
  const reopenedSummary: StepSummary = {
    step: 'reopened',
    status: reopenedProjection!.state.summary.status,
    stop: reopenedProjection!.authority?.stop ?? null,
    awaitsApproval: Boolean(reopenedProjection!.state.summary.awaitsApproval),
    awaitsBlockingQuestion: Boolean(reopenedProjection!.state.summary.awaitsBlockingQuestion),
    turnOutcome: reopenedProjection!.state.summary.turnOutcome ?? null,
    firstInputSubmissionKey: normalizeSubmissionKey(reopenedProjection!.firstInputSubmissionKey),
    stopping: reopenedProjection!.stopping,
    claimedCount: claimedBodies.length
  }

  return {
    summaries,
    items,
    reopenedItems,
    reopenedSummary,
    reopenedWaitingCount,
    claimedBodies
  }
}

describe('journal stop cache and waiting-card gate equivalence', () => {
  it('produces identical journal rows, summary sequence, claim timing, and reopen state', async () => {
    const [cached, uncached] = await Promise.all([
      runScriptedSession('cached'),
      runScriptedSession('uncached')
    ])

    expect(cached.summaries).toEqual(uncached.summaries)
    expect(cached.items).toEqual(uncached.items)
    expect(cached.reopenedItems).toEqual(uncached.reopenedItems)
    expect(cached.reopenedSummary).toEqual(uncached.reopenedSummary)
    expect(cached.claimedBodies).toEqual(uncached.claimedBodies)
    // Queued card stayed waiting during streaming and was claimed immediately when turn 2 ended.
    expect(
      cached.summaries.find((entry) => entry.step === 'turn-2-queued-mid-stream')?.claimedCount
    ).toBe(0)
    expect(
      cached.summaries.find((entry) => entry.step === 'turn-2-streaming-with-queued')?.claimedCount
    ).toBe(0)
    expect(
      cached.summaries.find((entry) => entry.step === 'turn-2-finished-claimed-queued')
        ?.claimedCount
    ).toBe(1)
    // Waiting count was seeded accurately at reopen (queued-after-reopen + queued-1 returned by hold-unsent recovery).
    expect(cached.reopenedWaitingCount).toBe(2)
  })

  it('memoizes chatHash identically to sha256 across repeated and evicted entries', () => {
    const expected = (sessionId: string) =>
      createHash('sha256').update(sessionId).digest('hex').slice(0, 8)
    for (let index = 0; index < 4_200; index += 1) {
      const sessionId = `session-hash-${index}`
      const first = describeJournalReaderOperation({
        kind: 'point',
        request: { sessionId, operation: { kind: 'latest-stop' } }
      })
      const second = describeJournalReaderOperation({
        kind: 'point',
        request: { sessionId, operation: { kind: 'latest-stop' } }
      })
      expect(first.chat).toBe(expected(sessionId))
      expect(second.chat).toBe(first.chat)
    }
    // Re-querying an evicted key still computes the exact hash.
    expect(
      describeJournalReaderOperation({
        kind: 'point',
        request: { sessionId: 'session-hash-0', operation: { kind: 'latest-stop' } }
      }).chat
    ).toBe(expected('session-hash-0'))
  })
})
