import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionDatabase
} from '../../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { journalSqlReads } from '../../agent-session-journal/journal-sql-reads'
import { SqlAgentSessionJournal } from '../../agent-session-journal/journal-sql-store'
import { SqlJournalAppends } from '../../agent-session-journal/journal-sql-appends'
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
    getConversation: () => view,
    replacedRuntime: () => undefined,
    usageLimitContinueCancelReceipt: () => undefined,
    isSessionTabVisible: (id: string) => id === SESSION,
    isSessionInBackground: () => false,
    listVisibleSessionIds: () => [SESSION],
    listBackgroundSessionIds: () => []
  }
  const onRecovered = vi.fn()
  const sessions = new Map<string, unknown>()
  const recovery = createUnopenedRootRecovery({
    openDeps: { journalDatabase, logger, store },
    store,
    sessions,
    serialize: (_id, work) => work(),
    reconcileLeases: async () => true,
    onRecovered,
    logger
  })
  cleanup(async () => recovery.dispose())
  const unsubscribe = journalDatabase.onSessionCommit(recovery.committed)
  cleanup(async () => unsubscribe())
  const reads = journalSqlReads(journalDatabase.readers, SESSION)
  return {
    recovery,
    readTurn: () => reads.itemBody(turn.itemId),
    reads,
    onRecovered,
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

it('recovers a running root after an idle empty schedule', async ({ onTestFinished }) => {
  const { recovery, readTurn } = await seedRunningRoot(onTestFinished)
  recovery.schedule([])
  recovery.schedule([SESSION])
  await recovery.recoverNow([])
  expect(await readTurn()).toMatchObject({ state: 'interrupted' })
})

it('retries the same running root when stale settlement fails before commit', async ({
  onTestFinished
}) => {
  const { recovery, readTurn } = await seedRunningRoot(onTestFinished)
  using _settlement = vi
    .spyOn(SqlJournalAppends.prototype, 'settleStaleState')
    .mockRejectedValueOnce(new Error('transient stale settlement failure'))

  await recovery.recoverNow([SESSION])
  expect(await readTurn()).toMatchObject({ state: 'running' })
  await recovery.recoverNow([SESSION])
  expect(await readTurn()).toMatchObject({ state: 'interrupted' })
})

it('leaves a usage-limited root running after failed repair I/O so the next sweep can settle it', async ({
  onTestFinished
}) => {
  const { recovery, readTurn, reads } = await seedRunningRoot(onTestFinished, true)
  using _repair = vi
    .spyOn(SqlJournalAppends.prototype, 'appendLifecycleBatch')
    .mockRejectedValueOnce(new Error('transient usage-limit repair failure'))

  await recovery.recoverNow([SESSION])
  expect(await readTurn()).toMatchObject({ state: 'running' })
  await recovery.recoverNow([SESSION])
  expect(await readTurn()).toMatchObject({ state: 'completed', outcome: 'failure' })
  expect(await reads.usageLimitCut()).toMatchObject({ resetsAt: NOW + 9000 })
})

it('notifies only committed recovery when releasing the journal owner fails', async ({
  onTestFinished
}) => {
  const { recovery, readTurn, reads, onRecovered, entries } = await seedRunningRoot(
    onTestFinished,
    true
  )
  const closeError = new Error('release owner failed')
  const write = SqlAgentSessionJournal.prototype.write
  using _close = vi.spyOn(SqlAgentSessionJournal.prototype, 'write').mockImplementation(function (
    this: SqlAgentSessionJournal,
    operation,
    prepare
  ) {
    return operation.kind === 'edit-lease' && operation.operation.kind === 'release-owner'
      ? Promise.reject(closeError)
      : write.call(this, operation, prepare)
  })
  using _repair = vi
    .spyOn(SqlJournalAppends.prototype, 'appendLifecycleBatch')
    .mockRejectedValueOnce(new Error('repair did not commit'))

  await recovery.recoverNow([SESSION])
  expect(await readTurn()).toMatchObject({ state: 'running' })
  expect(onRecovered).not.toHaveBeenCalled()

  await recovery.recoverNow([SESSION])
  expect(await reads.usageLimitCut()).toMatchObject({ resetsAt: NOW + 9000 })
  expect(onRecovered.mock.calls).toEqual([[SESSION]])
  const errors = entries.filter(({ fields }) => fields.scope === 'unopened-root-recovery')
  expect(errors).toHaveLength(2)
  expect(errors[0]?.fields.error).toBe(closeError)
  expect(errors[1]?.fields.error).toBe(closeError)
})

it.each(['own', 'concurrent', 'tokenless'] as const)(
  'classifies only dirty chats after recovery observes %s commits',
  async (notification) => {
    const { recovery, journalDatabase, reads, open, sessions } =
      await seedRunningRoot(onTestFinished)
    const close = SqlAgentSessionJournal.prototype.close
    using _interleave = vi
      .spyOn(SqlAgentSessionJournal.prototype, 'close')
      .mockImplementationOnce(function (this: SqlAgentSessionJournal) {
        const ownerToken = notification === 'concurrent' ? 'another-owner' : undefined
        if (notification !== 'own') {
          recovery.committed({ sessionId: SESSION, ownerToken })
        }
        return close.call(this)
      })
    using requests = vi.spyOn(journalDatabase.readers, 'database')
    const probes = () =>
      requests.mock.calls.filter(([operation]) => operation.kind === 'running-root-chats')
    const tick = async () => {
      recovery.tick()
      await recovery.recoverNow([])
    }
    recovery.mark(SESSION)
    await tick()
    await tick()
    expect(probes()).toHaveLength(notification === 'own' ? 1 : 2)
    const { session } = await open()
    const appendRoot = (id: string) =>
      session.journal.appendItem(
        { provider: 'orca', clientMessageId: id },
        { kind: 'turn', turnId: id, state: 'running', startedAt: NOW },
        { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    const committed = await appendRoot('committed-while-unloaded')
    await tick()
    expect(await reads.itemBody(committed.itemId)).toMatchObject({ state: 'interrupted' })
    sessions.set(SESSION, session)
    const evicted = await appendRoot('committed-while-loaded')
    await session.journal.close()
    sessions.delete(SESSION)
    await tick()
    expect(await reads.itemBody(evicted.itemId)).toMatchObject({ state: 'running' })
    recovery.mark(SESSION)
    await tick()
    expect(await reads.itemBody(evicted.itemId)).toMatchObject({ state: 'interrupted' })
  }
)

it('marks the imported conversation when an epoch first becomes readable', async ({
  onTestFinished
}) => {
  const { journalDatabase, identity } = await seedRunningRoot(onTestFinished)
  const committed = vi.fn()
  onTestFinished(journalDatabase.onSessionCommit(committed))
  const sessionId = `${SESSION}-import`
  await journalDatabase.openSession({ ...identity, sessionId, providerHandle: null })
  expect(committed.mock.calls).toEqual([[{ sessionId }]])
})

it('leaves the recovery backlog empty when classification resolves after disposal', async () => {
  const { recovery, journalDatabase, store } = await seedRunningRoot(onTestFinished)
  using _visible = vi.spyOn(store, 'isSessionTabVisible').mockReturnValue(true)
  using cleared = vi.spyOn(Set.prototype, 'clear')
  using _classify = vi
    .spyOn(journalDatabase.readers, 'database')
    .mockImplementationOnce(async () => {
      cleared.mockClear()
      recovery.dispose()
      return { kind: 'running-root-chats', sessionIds: null }
    })
  await recovery.recoverNow(Array.from({ length: 9 }, (_, index) => String(index)))
  expect(cleared.mock.contexts).toEqual([new Set(), new Set(), new Set(), new Set()])
})
