import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { claudeProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionSendBodyFingerprint } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  closeTestAgentSessionRecordStores,
  openTestAgentSessionDatabase,
  openTestAgentSessionRecordStore
} from '../../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { StructuredAgentSessionQueuedMessageDrain } from '../../agent-session-wire/delivery/structured-agent-session-queued-messages'
import { captureHostStructuredAgentSessionWork } from '../../agent-session-wire/observations/structured-agent-session-read-work'
import { createStructuredAgentSessionStatusReader } from '../../agent-session-wire/observations/structured-agent-session-status-reader'
import type { StructuredAgentSessionHostSession } from '../../agent-session-wire/host/structured-agent-session-host-types'
import { SqlAgentSessionJournal } from '../store/journal-sql-store'

const BASE_TIME = 1_800_000_000_000
const SESSION_ID = 'chat-m2-io-budget'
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

// PR #53353: Native chat streaming commits must stay at <= 2 reader requests and 1 write per commit
// when no queued cards are waiting (caching latestStop and gating empty-queue drain claims).
it('keeps reader requests <= 2 and writes at 1 per streaming commit when queue is empty', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-m2-io-budget-'))
  roots.push(root)
  let clock = BASE_TIME

  const store = await openTestAgentSessionRecordStore(root)
  const reserved = await store.reserveOwner({
    sessionId: SESSION_ID,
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
      operationId: `${BASE_TIME}-${'2'.repeat(32)}`,
      fingerprint: 'fp-1'
    },
    now: BASE_TIME
  })
  const fence = reserved.record.lease.runtimeFence
  await store.commitProcessIdentity({
    sessionId: SESSION_ID,
    fence,
    process: { hostId: 'local', pid: 4002, processStartTimeMs: BASE_TIME, spawnToken: 'spawn-1' },
    now: BASE_TIME
  })
  const record = await store.proveOwner({
    sessionId: SESSION_ID,
    fence,
    link: {
      linkId: 'link-1',
      handle: claudeProviderHandle('provider-1', null),
      origin: 'created',
      mintedAtFence: fence,
      observedAt: BASE_TIME
    },
    launchAccount: { kind: 'untracked' },
    now: BASE_TIME
  })

  const database = await openTestAgentSessionDatabase(root)
  const journal = await SqlAgentSessionJournal.open({
    database,
    identity: {
      sessionId: SESSION_ID,
      workspaceId: WORKSPACE_ID,
      hostId: 'local',
      agent: 'claude',
      providerHandle: claudeProviderHandle('provider-1', null)
    },
    now: () => clock
  })
  openJournals.push(journal)

  const sessions = new Map<string, StructuredAgentSessionHostSession>()
  sessions.set(SESSION_ID, {
    journal,
    params: {
      envelope: {
        sessionId: SESSION_ID,
        clientOperationId: `${BASE_TIME}-${'2'.repeat(32)}`,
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

  const logger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }
  const readStatus = createStructuredAgentSessionStatusReader(
    {
      sessions,
      getConversation: (id) => store.getConversation(id),
      now: () => clock,
      logger
    },
    () => {}
  )

  let serializeTail = Promise.resolve()
  const drain = new StructuredAgentSessionQueuedMessageDrain({
    getRecord: (id) => store.getRecord(id),
    sessions,
    serialize: <T>(_id: string, task: () => Promise<T>) => {
      const next = serializeTail.then(task)
      serializeTail = next.then(
        () => undefined,
        () => undefined
      )
      return next
    },
    conversationFence: () => fence,
    captureSelection: async (sessionId, activeJournal) => {
      await activeJournal.stopMarks.latest()
      return {
        authority: captureHostStructuredAgentSessionWork(
          { store, sessions },
          sessionId,
          activeJournal
        ),
        child: {
          fence,
          acquisitionGeneration: 'gen-1',
          ready: true,
          closing: false,
          stopping: false
        },
        steering: { kind: 'other' as const },
        mailJoinsTurn: true
      }
    },
    wakeDelivery: () => {},
    logger
  })

  const prompt = {
    kind: 'message' as const,
    role: 'user' as const,
    blocks: [{ type: 'text' as const, text: 'stream 20 commits' }]
  }
  await journal.appendSubmission({
    clientMessageId: 'msg-1',
    fence,
    origin: 'client',
    body: prompt,
    payloadFingerprint: agentSessionSendBodyFingerprint(SESSION_ID, prompt)
  })
  await journal.resolveDispatch({
    clientMessageId: 'msg-1',
    fence,
    state: 'accepted',
    providerIdentity: { provider: 'claude', sessionId: SESSION_ID, uuid: 'prov-msg-1' }
  })
  const turn = await journal.appendItem(
    { provider: 'claude', sessionId: SESSION_ID, uuid: 'turn-1' },
    { kind: 'turn', turnId: 'turn-1', state: 'running', userItemId: 'orca:msg-1' },
    { fence, ownerFence: fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  // Warm initial status observation once before measuring steady-state streaming commits.
  await readStatus(SESSION_ID, journal)

  const pointReads = vi.spyOn(database.readers, 'point')
  const writes = vi.spyOn(journal, 'write')
  const commits = 20

  for (let i = 1; i <= commits; i += 1) {
    clock += 50
    await journal.appendItem(
      { provider: 'claude', sessionId: SESSION_ID, uuid: 'assistant-1' },
      {
        kind: 'message',
        role: 'assistant',
        state: 'running',
        blocks: [{ type: 'text', text: `streaming chunk ${i}` }]
      },
      { fence, ownerFence: fence, turnScope: { kind: 'turn', turnItemId: turn.itemId } }
    )
    drain.schedule(SESSION_ID)
    await serializeTail
    // Simulate host status publish + stop check per commit.
    await journal.stopMarks.latest()
    await readStatus(SESSION_ID, journal)
  }

  const latestStopReads = pointReads.mock.calls.filter(
    ([req]) => req.operation.kind === 'latest-stop'
  ).length
  const totalReads = pointReads.mock.calls.length
  const totalWrites = writes.mock.calls.length

  expect(latestStopReads).toBe(0)
  expect(totalReads / commits).toBeLessThanOrEqual(2)
  expect(totalWrites / commits).toBe(1)
})
