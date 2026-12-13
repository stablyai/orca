import { agentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../shared/agent-session/failures/agent-session-failure-words'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { claudeProviderHandle } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionSendBodyFingerprint } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  closeTestAgentSessionRecordStores,
  openTestAgentSessionDatabase,
  openTestAgentSessionRecordStore
} from '../../runtime/agent-session/records/agent-session-record-store-test-harness'
import type { AgentSessionRecordStore } from '../../runtime/agent-session/records/agent-session-record-store'
import { structuredAgentSessionForkBoundary } from '../agent-session-wire/acquisition/structured-agent-session-fork-boundary'
import { SqlAgentSessionJournal } from './journal-sql-store'

const BASE_TIME = 1_800_000_000_000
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

async function createLiveRecord(
  store: AgentSessionRecordStore,
  sessionId: string,
  operationSuffix = '1'
) {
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
    spawnToken: `spawn-${operationSuffix}`,
    claimKeyId: 'key-1',
    handoffOperationId: null,
    probe: { outcome: 'reservation-unused' },
    operation: {
      callerKey: 'client-1',
      operationId: `${BASE_TIME}-${operationSuffix.repeat(32)}`,
      fingerprint: `fp-${operationSuffix}`
    },
    now: BASE_TIME
  })
  const fence = reserved.record.lease.runtimeFence
  await store.commitProcessIdentity({
    sessionId,
    fence,
    process: {
      hostId: 'local',
      pid: 4001,
      processStartTimeMs: BASE_TIME,
      spawnToken: `spawn-${operationSuffix}`
    },
    now: BASE_TIME
  })
  return store.proveOwner({
    sessionId,
    fence,
    link: {
      linkId: `link-${operationSuffix}`,
      handle: claudeProviderHandle(`provider-${operationSuffix}`, null),
      origin: 'created',
      mintedAtFence: fence,
      observedAt: BASE_TIME
    },
    now: BASE_TIME
  })
}

async function openFreshJournal(prefix: string, sessionId: string, operationSuffix = '1') {
  const root = await mkdtemp(join(tmpdir(), `orca-m2-${prefix}-`))
  roots.push(root)
  const clock = {
    value: BASE_TIME,
    tick(ms = 100) {
      this.value += ms
      return this.value
    }
  }
  const store = await openTestAgentSessionRecordStore(root)
  const record = await createLiveRecord(store, sessionId, operationSuffix)
  const database = await openTestAgentSessionDatabase(root)
  const journal = await SqlAgentSessionJournal.open({
    database,
    identity: {
      sessionId,
      workspaceId: WORKSPACE_ID,
      hostId: 'local',
      agent: 'claude',
      providerHandle: claudeProviderHandle(`provider-${operationSuffix}`, null)
    },
    now: () => clock.value
  })
  openJournals.push(journal)
  return { root, store, database, record, journal, clock }
}

async function assertMatchesFreshSql(journal: SqlAgentSessionJournal): Promise<void> {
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

describe('journal stop cache and waiting-card gate edge transitions', () => {
  it('invalidates Stop cache and resets waitingCount to undefined when post-commit or write steps throw', async () => {
    const { database, record, journal, clock } = await openFreshJournal(
      'fail-safe',
      'chat-failsafe'
    )
    const fence = record.lease.runtimeFence
    clock.tick()
    await journal.appendStopEvent({ reason: 'user-stop', turnId: 'turn-1' }, fence)

    // Warm both caches: latestStop holds the Stop row and waitingCount is 0.
    const initialStop = await journal.stopMarks.latest()
    expect(initialStop?.event.reason).toBe('user-stop')
    expect(journal.queuedMessages.waitingCount()).toBe(0)

    // Fail sessionEpoch() after epoch-replace commits on the writer.
    const sessionEpochSpy = vi
      .spyOn(database, 'sessionEpoch')
      .mockRejectedValueOnce(new Error('reader unavailable'))
    const pointSpy = vi.spyOn(database.readers, 'point')
    clock.tick()
    await expect(
      journal.write({
        kind: 'epoch-replace',
        reason: 'legacy_import',
        fence,
        items: []
      })
    ).rejects.toThrow('reader unavailable')
    sessionEpochSpy.mockRestore()

    // Waiting count failed safe to undefined; latestStop must re-read fresh SQL instead of serving a stale cache hit.
    expect(journal.queuedMessages.waitingCount()).toBeUndefined()
    const afterReplaceStop = await journal.stopMarks.latest()
    expect(pointSpy.mock.calls.filter(([req]) => req.operation.kind === 'latest-stop').length).toBe(
      1
    )
    expect(afterReplaceStop).toEqual(await journal.reads.latestStop())

    // Also fail inside writer.write (stale fence 0) after warming caches on a fresh handle.
    const second = await openFreshJournal('fail-write', 'chat-failwrite', '2')
    const fence2 = second.record.lease.runtimeFence
    second.clock.tick()
    await second.journal.appendStopEvent({ reason: 'user-stop', turnId: 'turn-a' }, fence2)
    expect((await second.journal.stopMarks.latest())?.event.reason).toBe('user-stop')
    expect(second.journal.queuedMessages.waitingCount()).toBe(0)

    const secondPointSpy = vi.spyOn(second.database.readers, 'point')
    await expect(
      second.journal.appendStopEvent({ reason: 'user-stop', turnId: 'turn-b' }, 0)
    ).rejects.toThrow()
    expect(second.journal.queuedMessages.waitingCount()).toBeUndefined()
    const afterWriteFailureStop = await second.journal.stopMarks.latest()
    expect(
      secondPointSpy.mock.calls.filter(([req]) => req.operation.kind === 'latest-stop').length
    ).toBe(1)
    expect(afterWriteFailureStop).toEqual(await second.journal.reads.latestStop())
  })

  it('matches full recompute across epoch-replace with prior Stop and waiting cards', async () => {
    const runEpochReplace = async (mode: 'cached' | 'uncached') => {
      const { record, journal, clock } = await openFreshJournal(
        `epoch-${mode}`,
        `chat-epoch-${mode}`
      )
      const fence = record.lease.runtimeFence
      clock.tick()
      await journal.appendStopEvent({ reason: 'user-stop', turnId: 'turn-1' }, fence)
      await journal.queuedMessages.insert({
        messageId: 'wait-before-replace',
        body: {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: 'waiting before epoch replace' }]
        },
        deliveryMode: 'queue'
      })
      // Warm caches before epoch-replace.
      expect((await journal.stopMarks.latest())?.event.reason).toBe('user-stop')
      expect(journal.queuedMessages.waitingCount()).toBe(1)

      clock.tick()
      await journal.write({
        kind: 'epoch-replace',
        reason: 'legacy_import',
        fence,
        items: [
          {
            identity: { provider: 'claude', sessionId: `chat-epoch-${mode}`, uuid: 'imported-1' },
            body: {
              kind: 'message',
              role: 'assistant',
              state: 'completed',
              blocks: [{ type: 'text', text: 'imported message' }]
            },
            turnScope: AGENT_JOURNAL_THREAD_SCOPE,
            ownerFence: fence
          }
        ]
      })
      if (mode === 'uncached') {
        journal.stopMarks.invalidate()
      }
      await assertMatchesFreshSql(journal)
      const stop = await journal.stopMarks.latest()
      const waiting = journal.queuedMessages.waitingCount()
      const page = await journal.history({ direction: 'tail', limit: 20 })
      expect(page.result.ok).toBe(true)
      return {
        stop,
        waiting,
        items: page.result.ok ? page.result.page.items.map((item) => item.body) : []
      }
    }

    const [cached, uncached] = await Promise.all([
      runEpochReplace('cached'),
      runEpochReplace('uncached')
    ])
    expect(cached).toEqual(uncached)
    expect(cached.items).toHaveLength(1)
  })

  // A context replacement keeps the physical epoch and its cards, so a floor left by a failed
  // close mark must keep holding them.
  it('keeps a failed reopen floor across a context replacement in the same epoch', async () => {
    const { record, journal, clock } = await openFreshJournal('floor', 'chat-floor')
    const fence = record.lease.runtimeFence
    clock.tick()
    await journal.appendStopEvent({ reason: 'user-stop', turnId: 'turn-1' }, fence)
    await journal.queuedMessages.insert({
      messageId: 'held-by-floor',
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'held' }] },
      deliveryMode: 'queue'
    })
    await expect(journal.markQueueReopen(fence - 1, 'close')).rejects.toThrow()
    const floor = journal.reopenFloor()
    expect(floor?.held).toBeGreaterThan(0)

    clock.tick()
    await journal.write({
      kind: 'epoch-replace',
      reason: 'legacy_import',
      fence,
      items: []
    })
    expect(journal.reopenFloor()).toEqual(floor)
  })

  it('matches full recompute across fork-install onto a session with warmed caches', async () => {
    const runForkInstall = async (mode: 'cached' | 'uncached') => {
      const sourceSessionId = 'chat-fork-src'
      const targetSessionId = 'chat-fork-dst'
      const {
        store,
        database,
        record: sourceRecord,
        journal: source,
        clock
      } = await openFreshJournal(`fork-${mode}`, sourceSessionId, '3')
      const sourceFence = sourceRecord.lease.runtimeFence

      // Seed source with a completed turn + message so a tip fork boundary exists.
      clock.tick()
      const prompt = {
        kind: 'message' as const,
        role: 'user' as const,
        blocks: [{ type: 'text' as const, text: 'source prompt' }]
      }
      await source.appendSubmission({
        clientMessageId: 'src-msg-1',
        fence: sourceFence,
        origin: 'client',
        body: prompt,
        payloadFingerprint: agentSessionSendBodyFingerprint(sourceSessionId, prompt)
      })
      await source.resolveDispatch({
        clientMessageId: 'src-msg-1',
        fence: sourceFence,
        state: 'accepted',
        providerIdentity: { provider: 'claude', sessionId: sourceSessionId, uuid: 'src-user-1' }
      })
      const turn = await source.appendItem(
        { provider: 'claude', sessionId: sourceSessionId, uuid: 'src-turn-1' },
        { kind: 'turn', turnId: 'src-turn-1', state: 'running', userItemId: 'orca:src-msg-1' },
        { fence: sourceFence, ownerFence: sourceFence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
      const assistant = await source.appendItem(
        { provider: 'claude', sessionId: sourceSessionId, uuid: 'src-asst-1' },
        {
          kind: 'message',
          role: 'assistant',
          state: 'completed',
          blocks: [{ type: 'text', text: 'source reply' }]
        },
        {
          fence: sourceFence,
          ownerFence: sourceFence,
          turnScope: { kind: 'turn', turnItemId: turn.itemId }
        }
      )
      await source.appendItem(
        { provider: 'claude', sessionId: sourceSessionId, uuid: 'src-turn-1' },
        {
          kind: 'turn',
          turnId: 'src-turn-1',
          state: 'completed',
          outcome: 'success',
          userItemId: 'orca:src-msg-1',
          completedAt: clock.tick()
        },
        { fence: sourceFence, ownerFence: sourceFence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )

      // Open empty target session and warm both caches before fork-install.
      const targetRecord = await createLiveRecord(store, targetSessionId, '4')
      const targetFence = targetRecord.lease.runtimeFence
      const target = await SqlAgentSessionJournal.open({
        database,
        identity: {
          sessionId: targetSessionId,
          workspaceId: WORKSPACE_ID,
          hostId: 'local',
          agent: 'claude',
          providerHandle: claudeProviderHandle('provider-target', null)
        },
        now: () => clock.value
      })
      openJournals.push(target)
      expect(await target.stopMarks.latest()).toBeNull()
      expect(target.queuedMessages.waitingCount()).toBe(0)

      // Prepare, stage, and install the fork from source into target.
      const read = await source.reads.forkBoundary(assistant.itemId, undefined, true)
      const boundary = structuredAgentSessionForkBoundary(
        read.snapshot,
        sourceRecord,
        assistant.itemId,
        'tip'
      )
      expect(boundary).not.toBeNull()
      const copy = await database.prepareForkCopy({
        source: {
          sessionId: sourceSessionId,
          throughItemId: assistant.itemId,
          capability: 'tip',
          retained: boundary!.retained,
          location: sourceRecord.location,
          submissionsToken: read.submissionsToken
        }
      })
      const installation = await target.stageFork(copy, {
        fence: targetFence,
        operationId: `${BASE_TIME}-${'9'.repeat(32)}`,
        fingerprint: 'fork-fp-1'
      })
      const receipt = store.conversationReceipts.forkBoundary(targetSessionId, {
        sessionId: sourceSessionId,
        itemId: assistant.itemId,
        childBoundary: { kind: 'start' }
      })
      const targetPointSpy = vi.spyOn(database.readers, 'point')
      await target.write({ kind: 'fork-install' }, () => ({
        receipt,
        forkInstall: installation
      }))

      if (mode === 'uncached') {
        target.stopMarks.invalidate()
      }
      const stop = await target.stopMarks.latest()
      // fork-install must invalidate target's warmed Stop cache so latest() re-reads from SQL.
      expect(
        targetPointSpy.mock.calls.filter(([req]) => req.operation.kind === 'latest-stop').length
      ).toBe(1)
      await assertMatchesFreshSql(target)
      const waiting = target.queuedMessages.waitingCount()
      const page = await target.history({ direction: 'tail', limit: 20 })
      expect(page.result.ok).toBe(true)
      return {
        stop,
        waiting,
        items: page.result.ok ? page.result.page.items.map((item) => item.body) : []
      }
    }

    const [cached, uncached] = await Promise.all([
      runForkInstall('cached'),
      runForkInstall('uncached')
    ])
    expect(cached).toEqual(uncached)
    expect(cached.items.length).toBeGreaterThan(0)
    expect(cached.waiting).toBe(0)
  })

  it('matches full recompute across stop-accept withdrawals of unopened sends', async () => {
    const runStopAcceptWithdrawal = async (mode: 'cached' | 'uncached') => {
      const sessionId = `chat-stop-withdraw-${mode}`
      const { record, journal, clock } = await openFreshJournal(`stop-withdraw-${mode}`, sessionId)
      const fence = record.lease.runtimeFence

      // Running turn + an unhanded-over personal send waiting for delivery.
      clock.tick()
      const firstPrompt = {
        kind: 'message' as const,
        role: 'user' as const,
        blocks: [{ type: 'text' as const, text: 'running prompt' }]
      }
      await journal.appendSubmission({
        clientMessageId: 'msg-running',
        fence,
        origin: 'client',
        handoverRecorded: true,
        body: firstPrompt,
        payloadFingerprint: agentSessionSendBodyFingerprint(sessionId, firstPrompt)
      })
      await journal.resolveDispatch({
        clientMessageId: 'msg-running',
        fence,
        state: 'accepted',
        providerIdentity: { provider: 'claude', sessionId, uuid: 'prov-running' }
      })
      await journal.appendItem(
        { provider: 'claude', sessionId, uuid: 'turn-running' },
        { kind: 'turn', turnId: 'turn-running', state: 'running', userItemId: 'orca:msg-running' },
        { fence, ownerFence: fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
      const unopenedPrompt = {
        kind: 'message' as const,
        role: 'user' as const,
        blocks: [{ type: 'text' as const, text: 'held before handover' }]
      }
      await journal.appendSubmission({
        clientMessageId: 'msg-unopened',
        fence,
        origin: 'client',
        handoverRecorded: true,
        body: unopenedPrompt,
        payloadFingerprint: agentSessionSendBodyFingerprint(sessionId, unopenedPrompt)
      })
      // Warm both caches before stop-accept.
      expect(await journal.stopMarks.latest()).toBeNull()
      expect(journal.queuedMessages.waitingCount()).toBe(0)

      clock.tick()
      const accepted = await journal.acceptStop({
        event: { reason: 'user-stop', turnId: 'turn-running' },
        fence,
        liveTurnId: 'turn-running'
      })
      expect(accepted.withdrawn).toContain('msg-unopened')

      if (mode === 'uncached') {
        journal.stopMarks.invalidate()
      }
      await assertMatchesFreshSql(journal)
      const stop = await journal.stopMarks.latest()
      const waiting = journal.queuedMessages.waitingCount()
      const cards = await journal.queuedMessages.list()
      return {
        withdrawn: accepted.withdrawn,
        stopReason: stop?.event.reason ?? null,
        stopSequence: stop?.sequence ?? null,
        waiting,
        cardStates: cards.map((card) => ({ id: card.messageId, state: card.state }))
      }
    }

    const [cached, uncached] = await Promise.all([
      runStopAcceptWithdrawal('cached'),
      runStopAcceptWithdrawal('uncached')
    ])
    expect(cached).toEqual(uncached)
    expect(cached.stopReason).toBe('user-stop')
  })

  it('matches full recompute across crash recovery (pending-unknown and hold-unsent, live and at reopen)', async () => {
    const runRecovery = async (mode: 'cached' | 'uncached') => {
      const sessionId = `chat-recovery-${mode}`
      const { database, record, journal, clock } = await openFreshJournal(
        `recovery-${mode}`,
        sessionId
      )
      const fence = record.lease.runtimeFence

      // 1. Handed-over pending send (becomes unknown) + unhanded personal send (becomes waiting card).
      clock.tick()
      const handedPrompt = {
        kind: 'message' as const,
        role: 'user' as const,
        blocks: [{ type: 'text' as const, text: 'handed over before crash' }]
      }
      await journal.appendSubmission({
        clientMessageId: 'msg-pending',
        fence,
        origin: 'client',
        handoverRecorded: true,
        body: handedPrompt,
        payloadFingerprint: agentSessionSendBodyFingerprint(sessionId, handedPrompt)
      })
      await journal.prepareHandover({
        clientMessageId: 'msg-pending',
        fence,
        turnScope: AGENT_JOURNAL_THREAD_SCOPE,
        body: handedPrompt
      })

      const unsentPrompt = {
        kind: 'message' as const,
        role: 'user' as const,
        blocks: [{ type: 'text' as const, text: 'unsent personal prompt' }]
      }
      await journal.appendSubmission({
        clientMessageId: 'msg-unsent',
        fence,
        origin: 'client',
        handoverRecorded: true,
        body: unsentPrompt,
        payloadFingerprint: agentSessionSendBodyFingerprint(sessionId, unsentPrompt)
      })
      // Warm caches before direct recovery writes on the live handle.
      expect(await journal.stopMarks.latest()).toBeNull()
      expect(journal.queuedMessages.waitingCount()).toBe(0)

      // Direct pending-unknown + hold-unsent (chatClosed) on the live handle.
      clock.tick()
      await journal.write({ kind: 'pending-unknown', fence })
      if (mode === 'uncached') {
        journal.stopMarks.invalidate()
      }
      await assertMatchesFreshSql(journal)

      clock.tick()
      await journal.write({
        kind: 'hold-unsent',
        fence,
        hold: { cause: 'chatClosed' }
      })
      if (mode === 'uncached') {
        journal.stopMarks.invalidate()
      }
      await assertMatchesFreshSql(journal)
      const liveWaiting = journal.queuedMessages.waitingCount()

      // 2. Also exercise open-time crash recovery (`recover: { fence }`) on another pending + unsent pair.
      clock.tick()
      const handedAtReopen = {
        kind: 'message' as const,
        role: 'user' as const,
        blocks: [{ type: 'text' as const, text: 'pending across crash' }]
      }
      await journal.appendSubmission({
        clientMessageId: 'msg-pending-reopen',
        fence,
        origin: 'client',
        handoverRecorded: true,
        body: handedAtReopen,
        payloadFingerprint: agentSessionSendBodyFingerprint(sessionId, handedAtReopen)
      })
      await journal.prepareHandover({
        clientMessageId: 'msg-pending-reopen',
        fence,
        turnScope: AGENT_JOURNAL_THREAD_SCOPE,
        body: handedAtReopen
      })
      const unsentAtReopen = {
        kind: 'message' as const,
        role: 'user' as const,
        blocks: [{ type: 'text' as const, text: 'unsent across reopen' }]
      }
      await journal.appendSubmission({
        clientMessageId: 'msg-unsent-reopen',
        fence,
        origin: 'client',
        handoverRecorded: true,
        body: unsentAtReopen,
        payloadFingerprint: agentSessionSendBodyFingerprint(sessionId, unsentAtReopen)
      })
      await journal.close()

      const reopened = await SqlAgentSessionJournal.open({
        database,
        identity: {
          sessionId,
          workspaceId: WORKSPACE_ID,
          hostId: 'local',
          agent: 'claude',
          providerHandle: claudeProviderHandle('provider-1', null)
        },
        recover: { fence },
        now: () => clock.value
      })
      openJournals.push(reopened)
      if (mode === 'uncached') {
        reopened.stopMarks.invalidate()
      }
      await assertMatchesFreshSql(reopened)
      const pendingSub = await reopened.reads.submission('msg-pending')
      const pendingReopenSub = await reopened.reads.submission('msg-pending-reopen')
      const unsentSub = await reopened.reads.submission('msg-unsent')
      const reopenSub = await reopened.reads.submission('msg-unsent-reopen')
      const cards = await reopened.queuedMessages.list()
      return {
        liveWaiting,
        reopenedWaiting: reopened.queuedMessages.waitingCount(),
        pendingState: pendingSub?.dispatchState,
        pendingReopenState: pendingReopenSub?.dispatchState,
        unsentRejection: unsentSub?.rejection?.kind ?? null,
        reopenRejection: reopenSub?.rejection?.kind ?? null,
        cards: cards.map((card) => ({ id: card.messageId, state: card.state }))
      }
    }

    const [cached, uncached] = await Promise.all([runRecovery('cached'), runRecovery('uncached')])
    expect(cached).toEqual(uncached)
    expect(cached.liveWaiting).toBe(1)
    expect(cached.reopenedWaiting).toBe(2)
    expect(cached.pendingState).toBe('unknown')
    expect(cached.pendingReopenState).toBe('unknown')
    expect(cached.unsentRejection).toBe('chatClosed')
    expect(cached.reopenRejection).toBe('hostRestarted')
  })
})

it('claims only the selected guidance revision in the active turn and holds uncertain delivery across Stop', async () => {
  const sessionId = 'chat-guide'
  const { journal, record, clock } = await openFreshJournal('guide', sessionId)
  const fence = record.lease.runtimeFence
  const turnId = 'primary'
  await journal.appendItem(
    { provider: 'claude', sessionId, uuid: turnId },
    { kind: 'turn', turnId, state: 'running', userItemId: 'orca:p' },
    { fence, ownerFence: fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  const body = {
    kind: 'message' as const,
    role: 'user' as const,
    blocks: [{ type: 'text' as const, text: 'guide' }]
  }
  await journal.queuedMessages.insert({ messageId: 'card', body, deliveryMode: 'queue' })
  const [row] = await journal.queuedMessages.list()
  const revision = row?.rowRevision ?? -1
  const claim = (expectedRowRevision: number, primaryTurnId = turnId, clientMessageId = 'g') =>
    journal.appendSubmission(
      {
        clientMessageId,
        origin: 'client',
        body,
        handoverRecorded: true,
        fence,
        payloadFingerprint: agentSessionSendBodyFingerprint(sessionId, body),
        guidanceOnly: {
          primaryTurnId,
          primaryClientMessageId: 'p',
          providerSessionId: 's',
          acquisitionGeneration: 'gen',
          relayId: 'r',
          primaryRpcId: 1,
          guideRpcId: 2,
          expectedRowRevision
        }
      },
      { messageId: 'card', expect: 'waiting' }
    )
  await expect(claim(revision + 1)).rejects.toThrow()
  await expect(claim(revision, 'stale')).rejects.toThrow()
  await claim(revision, turnId, 'unwritten')
  await journal.settleLateDispatch({
    clientMessageId: 'unwritten',
    fence,
    state: 'rejected',
    ...agentSessionFailureWords(agentSessionFailureFact('cancelled', { neverReachedAgent: true }), {
      surface: 'rejection',
      agentName: 'Hermes'
    })
  })
  const [returned] = await journal.queuedMessages.list()
  expect(returned).toMatchObject({ state: 'waiting', holdReason: 'send_failed', messageId: 'card' })
  await claim(returned?.rowRevision ?? -1)
  expect(await journal.queuedMessages.list()).toMatchObject([
    { state: 'dispatched', guidancePending: true }
  ])
  expect(journal.queuedMessages.waitingCount()).toBe(0)
  const stoppedAt = clock.tick()
  await journal.appendStopEvent({ reason: 'user-stop', turnId }, fence)
  clock.tick()
  await journal.appendStopEvent({ reason: 'user-stop', turnId }, fence)
  const pair = await journal.reads.input({ kind: 'guide-pair', clientMessageId: 'g' })
  expect(pair.marker?.stop).toEqual({ reason: 'stop', stoppedAt })
  expect(pair.submission?.handedOverAt).toBeDefined()
  await journal.settleLateDispatch({
    clientMessageId: 'g',
    state: 'unknown',
    reason: 'lost',
    fence,
    recovered: true
  })
  expect(await journal.queuedMessages.list()).toMatchObject([
    { state: 'dispatched', guidanceUnconfirmed: true }
  ])
  await journal.settleLateDispatch({
    clientMessageId: 'g',
    state: 'accepted',
    providerIdentity: { provider: 'orca', clientMessageId: 'g' },
    fence
  })
  expect(await journal.queuedMessages.list()).toEqual([])
})
