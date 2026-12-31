import { insertPRCheckEvent } from '../../../github/pr-watch/pr-check-event-tables'
import { insertPRChatAction } from '../../../github/pr-watch/pr-watch-tables'
import { prWatchStorage } from '../../../github/pr-watch/pr-watch-storage'
import { withTestAgentSessionDatabase } from '../../../runtime/agent-session/records/agent-session-record-store-persistence.test-fixture'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import { agentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionDatabase
} from '../../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { journalSqlReads } from '../../agent-session-journal/journal-sql-reads'
import { SqlJournalAppends } from '../../agent-session-journal/store/journal-sql-appends'
import { openStructuredAgentSessionConversationJournal } from '../host/structured-agent-session-conversation-open'
import { recordingStructuredAgentSessionLogger } from '../host/testing/structured-agent-session-logger.test-fixture'
import { createUnopenedRootRecovery } from './structured-agent-session-unopened-root-recovery'
import {
  NOW,
  record,
  SESSION
} from './testing/structured-agent-session-restart-resume.test-fixture'

async function seedRunningRoot(cleanup: (close: () => Promise<void>) => void, limited = false) {
  const root = await mkdtemp(join(tmpdir(), 'orca-unopened-root-'))
  cleanup(async () => {
    await closeTestAgentSessionDatabase(root)
    await rm(root, { recursive: true, force: true })
  })
  const journalDatabase = await openTestAgentSessionDatabase(root)
  const { logger, entries } = recordingStructuredAgentSessionLogger()
  const base = record()
  const view = agentSessionConversationView({
    ...base,
    lease: {
      ...base.lease,
      deathEvidence: {
        kind: 'exit-observed',
        detail: 'SIGTERM',
        observedAt: NOW + 5000,
        ownerFence: 1
      }
    }
  })
  const { session } = await openStructuredAgentSessionConversationJournal(
    { journalDatabase, logger },
    view,
    { acquisition: true }
  )
  const turn = await session.journal.appendItem(
    { provider: 'orca', clientMessageId: 'running-root' },
    { kind: 'turn', turnId: 'running-root', state: 'running', startedAt: NOW },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  if (limited) {
    await session.journal.appendItem(
      { provider: 'orca', clientMessageId: 'usage-limit' },
      {
        kind: 'status',
        tone: 'warning',
        ...agentSessionFailureWords(
          agentSessionFailureFact('usageLimitReached', { usageLimit: { resetsAt: NOW + 9000 } }),
          { surface: 'row' }
        )
      },
      { fence: 1, turnScope: { kind: 'turn', turnItemId: turn.itemId } }
    )
  }
  await session.journal.close()

  const store = {
    getConversation: (_id = SESSION) => view,
    replacedRuntime: () => undefined,
    usageLimitContinueCancelReceipt: () => undefined,
    isSessionTabVisible: (id: string): boolean => id === SESSION,
    isSessionInBackground: () => false,
    listVisibleSessionIds: () => [SESSION],
    listBackgroundSessionIds: () => []
  }
  const clock = { now: NOW, blocked: false }
  let recordsChanged: (...ids: string[]) => void
  const reconcileLeases = vi.fn(async () => !clock.blocked)
  const onRecovered = vi.fn()
  const onExternalCommit = vi.fn()
  const sessions = new Map<string, unknown>()
  const recovery = createUnopenedRootRecovery({
    openDeps: { journalDatabase, logger, store },
    store,
    sessions,
    serialize: (_id, work) => work(),
    now: () => clock.now,
    hasUnreconciled: () => clock.blocked,
    onRecordsChanged: (listener) => {
      recordsChanged = (...ids) => listener(ids, false)
      return () => {}
    },
    reconcileLeases,
    onRecovered,
    onExternalCommit,
    logger
  })
  cleanup(async () => recovery.dispose())
  const unsubscribe = journalDatabase.onSessionCommit(recovery.committed)
  cleanup(async () => unsubscribe())
  const reads = journalSqlReads(journalDatabase.readers, SESSION)
  return {
    recovery,
    reconcileLeases,
    clock,
    recordsChanged: (...ids: string[]) => recordsChanged(...ids),
    readTurn: () => reads.itemBody(turn.itemId),
    reads,
    onRecovered,
    onExternalCommit,
    entries,
    journalDatabase,
    store,
    sessions,
    identity: session.journal.identity,
    open: () =>
      openStructuredAgentSessionConversationJournal({ journalDatabase, logger }, view, {
        acquisition: true
      })
  }
}

it('preserves a pending send, interrupted turn, waiting card and CI delivery until a move is cancelled', async ({
  onTestFinished
}) => {
  const { open, store, journalDatabase, readTurn, reads } = await seedRunningRoot(onTestFinished)
  const {
    session: { journal }
  } = await open()
  const body: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'hello' }]
  }
  await journal.appendSubmission({
    clientMessageId: 'unconfirmed',
    payloadFingerprint: 'fp',
    body,
    fence: 1,
    handoverRecorded: true
  })
  await journal.queuedMessages.insert({ messageId: 'later', body, deliveryMode: 'queue' })
  const before = journal.cursor()
  await journal.close()
  await withTestAgentSessionDatabase(journalDatabase.stateDirectory, (db) => {
    const headSha = 'a'.repeat(40)
    insertPRChatAction(db, {
      chatId: SESSION,
      anchor: { itemId: 'push', revision: 1 },
      forgeHost: 'github.com',
      owner: 'example',
      repo: 'project',
      number: 12,
      kind: 'pushed',
      headSha,
      observedAt: NOW
    })
    insertPRCheckEvent(db, {
      prKey: 'github.com/example/project#12',
      headSha,
      verdict: 'success',
      observedAt: NOW,
      isCurrentHead: true
    })
  })
  const owed = () => prWatchStorage(journalDatabase).read({ kind: 'has-delivery', chatId: SESSION })
  const deps = { journalDatabase, store, logger: recordingStructuredAgentSessionLogger().logger }
  const view = store.getConversation()
  const { session } = await openStructuredAgentSessionConversationJournal(deps, {
    ...view,
    chatMove: {
      state: 'locked',
      label: 'studio-server',
      workspaceId: 'repo::/work',
      installationId: 'studio',
      sessionId: 'arrived'
    }
  })
  try {
    expect(session.journal.cursor()).toEqual(before)
    expect(await session.journal.queuedMessages.get('later')).toMatchObject({ state: 'waiting' })
    expect(await reads.pendingSubmissions()).toHaveLength(1)
    expect(await readTurn()).toMatchObject({ state: 'running' })
    expect(await owed()).toBe(true)
    await expect(
      session.journal.queuedMessages.insert({ messageId: 'extra', body })
    ).rejects.toMatchObject({ code: 'journal_read_only' })
  } finally {
    await session.journal.close()
  }
  const resumed = await openStructuredAgentSessionConversationJournal(deps, view)
  await resumed.session.journal.close()
  expect(await reads.pendingSubmissions()).toHaveLength(0)
  expect(await readTurn()).toMatchObject({ state: 'interrupted' })
  expect(await owed()).toBe(false)
})

it('retries the same running root when stale settlement fails before commit', async ({
  onTestFinished
}) => {
  const { recovery, readTurn, clock } = await seedRunningRoot(onTestFinished)
  using _settlement = vi
    .spyOn(SqlJournalAppends.prototype, 'settleStaleState')
    .mockRejectedValueOnce(new Error('transient stale settlement failure'))

  await recovery.recoverNow([SESSION])
  expect(await readTurn()).toMatchObject({ state: 'running' })
  clock.now += 10_000
  await recovery.recoverNow([SESSION])
  expect(await readTurn()).toMatchObject({ state: 'interrupted' })
})

it('leaves a usage-limited root running after failed repair I/O so the next sweep can settle it', async ({
  onTestFinished
}) => {
  const { recovery, readTurn, reads, clock } = await seedRunningRoot(onTestFinished, true)
  using _repair = vi
    .spyOn(SqlJournalAppends.prototype, 'appendLifecycleBatch')
    .mockRejectedValueOnce(new Error('transient usage-limit repair failure'))

  await recovery.recoverNow([SESSION])
  expect(await readTurn()).toMatchObject({ state: 'running' })
  clock.now += 10_000
  await recovery.recoverNow([SESSION])
  expect(await readTurn()).toMatchObject({ state: 'completed', outcome: 'failure' })
  expect(await reads.usageLimitCut()).toMatchObject({ resetsAt: NOW + 9000 })
})
