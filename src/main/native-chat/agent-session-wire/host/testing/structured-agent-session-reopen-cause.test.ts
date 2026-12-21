import { afterEach, describe, expect, it, vi } from 'vitest'
import Database from '../../../../sqlite/sync-database'
import { journalDomainDatabasePath } from '../../../agent-session-journal/database/journal-host-database'
import { agentJournalSubmissionKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  hostTestSendParams,
  HOST_TEST_NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'

// The host says why it reopened a chat's queue: a restart's hold stays releasable for the person
// later, while closing the chat holds its cards until the person acts.
let rig: QueuedMessageTestRig

afterEach(() => rig.dispose())

async function queuedBehindRunningTurn(): Promise<void> {
  const working = await rig.workingSend()
  await rig.settleAccepted(working, 'working')
  await rig.journal().appendItem(
    { provider: 'codex', threadId: THREAD, turnId: `turn-of-${working}`, ordinal: 0 },
    {
      kind: 'turn',
      turnId: `turn-of-${working}`,
      startedAt: HOST_TEST_NOW,
      userItemId: agentJournalSubmissionKey(working),
      state: 'running'
    },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  const result = await rig.send('then fix the tests', 'queue-if-active').result
  if (!result.ok || !('queued' in result.value)) {
    throw new Error(`expected a queued card, got ${JSON.stringify(result)}`)
  }
}

/** The saved head, read through a separate read-only connection. */
async function savedHolds(): Promise<{ reopened: number; held: number }> {
  await rig.host.flushAllStreamedEvents()
  const db = new Database(journalDomainDatabasePath(rig.root), { readonly: true })
  try {
    const row = db
      .prepare(`SELECT queue_reopened_sequence AS reopened, queue_held_sequence AS held
        FROM journal_chat_state WHERE session_id=?`)
      .get(SESSION)!
    return { reopened: Number(row.reopened), held: Number(row.held) }
  } finally {
    db.close()
  }
}

describe('why a queue was reopened', () => {
  it('records a restart without a held part', async () => {
    rig = await createQueuedMessageTestRig({ restartable: true })
    await queuedBehindRunningTurn()
    await rig.restartHostProcess()
    await rig.queuePause()

    const holds = await savedHolds()
    expect(holds.reopened).toBeGreaterThan(0)
    expect(holds.held).toBe(0)
  })

  it('records a close as held for the person', async () => {
    rig = await createQueuedMessageTestRig()
    await queuedBehindRunningTurn()
    await rig.host.close(SESSION, 'user-close')

    const holds = await savedHolds()
    expect(holds.reopened).toBeGreaterThan(0)
    expect(holds.held).toBe(holds.reopened)
  })
})

it('a late send cannot reopen a journal on a retired host', async () => {
  rig = await createQueuedMessageTestRig({ restartable: true })
  const previous = rig.host
  await rig.restartHostProcess()
  await rig.queuePause()
  const params = hostTestSendParams('late message')
  params.envelope.expectedRuntimeFence = rig.store.getConversation(SESSION)!.currentFence
  const result = await previous.send(QUEUED_RIG_CALLER, params)
  expect(result).toMatchObject({ ok: false, refusal: { code: 'agent_session_ownership_unknown' } })
  expect(await rig.submission(params.envelope.clientOperationId)).toBeUndefined()
})

it('a suspended open cannot recover the replacement host’s new message as abandoned', async () => {
  rig = await createQueuedMessageTestRig({ restartable: true })
  await rig.restartHostProcess()
  const database = rig.host.deps.journalDatabase
  const open = database.openSession.bind(database)
  const entered = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  vi.spyOn(database, 'openSession').mockImplementationOnce(async (...args) => {
    entered.resolve()
    await resume.promise
    return open(...args)
  })
  const stale = rig.host.history({ sessionId: SESSION, direction: 'tail' })
  await entered.promise
  await rig.restartHostProcess()
  const fresh = rig.send('still pending', 'queue-if-active', {
    internal: true,
    fence: rig.store.getConversation(SESSION)!.currentFence
  })
  const received = await fresh.result
  resume.resolve()
  await expect(stale).rejects.toMatchObject({
    refusal: { code: 'agent_session_ownership_unknown' }
  })
  expect(received.ok).toBe(true)
  expect(await rig.journal().reads.submission(fresh.id)).toMatchObject({ dispatchState: 'pending' })
})
