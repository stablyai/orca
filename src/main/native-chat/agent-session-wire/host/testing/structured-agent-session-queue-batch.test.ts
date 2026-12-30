import { PiRpcTurns } from '../../../../pi/rpc/rpc-turns'
import { dispatchPiRpcMessage } from '../../../../pi/rpc/rpc-message-dispatch'
import type { PiRpcSession } from '../../../../pi/rpc/rpc-session'
import { recordingStructuredAgentSessionLogger } from './structured-agent-session-logger.test-fixture'
import { dispatchCodexTurn } from '../../../../codex/structured/turns/codex-structured-turn-start'
import { createCodexDispatchEchoes } from '../../../../codex/structured/turns/codex-structured-dispatch-echo'
import { createCodexTurnOpenWaits } from '../../../../codex/structured/turns/codex-structured-turn-open-wait'
import { CodexAppServerRequestError } from '../../../../codex/app-server/codex-app-server-request-error'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentJournalMessageItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { queueBatchAttempt } from '../../../../../shared/agent-session/view/structured-agent-session-queue-batch'
import { batchRequest, openBatchTurn } from './structured-agent-session-queue-batch.test-fixture'
import { appendUsageLimitedTurn } from './structured-agent-session-usage-limited-turn.test-fixture'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { withTestAgentSessionDatabase } from '../../../../runtime/agent-session/records/agent-session-record-store-persistence.test-fixture'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import { typedOnAnotherDevice } from '../../../../bots/turns/bot-typed-in-orca'
import {
  QUEUE_BATCH_BLOCK_COPY,
  type AgentSessionQueueBatch
} from '../../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD,
  HOST_TEST_NOW,
  hostTestMessage,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { admitOutcomeFormat1 } from '../../../agent-session-journal/outcomes/journal-outcome-format-1'
import { leaveUnfinishedWork } from './structured-agent-session-leftover-settlement.test-fixture'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  vi.restoreAllMocks()
  await rig?.dispose()
  rig = undefined
})

function journal() {
  return rig!.host.collaboratorsForTests().sessions.get(SESSION)!.journal
}

async function seedQueue(
  bodies: AgentJournalMessageItem[],
  configure?: (
    index: number
  ) => Partial<Parameters<ReturnType<typeof journal>['queuedMessages']['insert']>[0]>,
  rigOptions?: Parameters<typeof createQueuedMessageTestRig>[0],
  turnId?: string,
  owed = false
) {
  const current = (rig = await createQueuedMessageTestRig(rigOptions))
  const finish = await openBatchTurn(current, turnId, owed)
  for (const [index, body] of bodies.entries()) {
    await journal().queuedMessages.insert({
      messageId: hostTestOperationId(),
      body,
      unattended: false,
      deliveryMode: 'queue',
      ...configure?.(index)
    })
  }
  return finish
}

async function publishedCards() {
  const reply = await rig!.host.history({ sessionId: SESSION, direction: 'tail' })
  if (!reply.ok) {
    throw new Error('history refused')
  }
  return reply.page.queuedMessages ?? []
}

async function snapshot(): Promise<AgentSessionQueueBatch> {
  const cards = await publishedCards()
  return { revision: cards[0]!.batchRevision!, messageIds: cards.map((card) => card.messageId) }
}

function sendAll(batch: AgentSessionQueueBatch, clientMessageId = hostTestOperationId()) {
  return batchRequest(rig!, batch, clientMessageId)()
}

// The previous Orca refuses a chat holding any submission key its format-1 schema lacks.
const PREVIOUS_ORCA_KEYS =
  'acceptedSequence clientMessageId dispatchState fence handoverRecorded origin payloadFingerprint providerItemId queuedMessageId reason resolvedAt submittedAt submittedSequence'
async function expectPreviousOrcaOpens(id: string) {
  const sql = 'SELECT payload_json AS json FROM journal_submission_attempts WHERE message_id=?'
  const json = String(
    await withTestAgentSessionDatabase(rig!.root, (db) => db.prepare(sql).get(id)!.json)
  )
  expect(Object.keys(JSON.parse(json)).sort().join(' ')).toBe(PREVIOUS_ORCA_KEYS)
  const key = JSON.stringify(id)
  const record = { field: 'submissions', key, deleted: false, json: `[${key},${json}]` }
  expect(admitOutcomeFormat1(record)).not.toBe('unknown')
}

async function liveBatch(liveTurnId = 'running-turn') {
  return { ...(await snapshot()), liveTurnId }
}

function beforeResumeWrite(change: () => Promise<unknown>) {
  const j = journal()
  const write = j.write.bind(j)
  j.write = async (operation, prepare) => {
    if (operation.kind === 'queue-resume' && !operation.onlyRestarted) {
      j.write = write
      await change()
    }
    return write(operation, prepare)
  }
}

const superseded = {
  ok: false,
  refusal: {
    code: 'agent_session_operation_invalid',
    details: { reason: 'continuationSuperseded' }
  }
}
const resumed = { ok: true, value: { resumed: true } }

it.each(['admitted', 'gate', 'write'])('keeps a failure ahead of Resume (%s)', async (when) => {
  const finish = await seedQueue([hostTestMessage('keep me')])
  const j = journal()
  await j.appendQueueReopen(1, 'restart')
  const [card] = await j.queuedMessages.list()
  let failed: ReturnType<typeof j.cursor> | undefined
  const fail = async () => {
    failed = (await finish()).cursor
  }
  if (when === 'write') {
    beforeResumeWrite(fail)
  } else if (when === 'gate') {
    const cut = j.reads.usageLimitCut
    vi.spyOn(j.reads, 'usageLimitCut').mockImplementationOnce(async (options) => {
      await fail()
      return cut(options)
    })
  } else {
    const read = j.queueResumeCauses.bind(j)
    vi.spyOn(j, 'queueResumeCauses').mockImplementationOnce(async () => {
      const release = Promise.withResolvers<void>()
      const held = j.readInOrder(() => release.promise)
      const failure = fail()
      const baseline = await read().finally(release.resolve)
      await Promise.all([held, failure])
      return baseline
    })
  }
  expect(await rig!.resume()).toMatchObject(superseded)
  expect(j.cursor()).toEqual(failed)
  expect(await j.queuedMessages.get(card!.messageId)).toMatchObject({ state: 'waiting' })
  expect(await rig!.handoff(card!.messageId)).toBeUndefined()
  expect(await rig!.resume()).toMatchObject(resumed)
})

it('leaves a failure committed after Resume in force', async () => {
  const finish = await seedQueue([hostTestMessage('later')])
  expect(await rig!.resume()).toMatchObject({ ok: true, value: { resumed: false } })
  await journal().appendQueueReopen(1, 'restart')
  expect(await rig!.resume()).toMatchObject(resumed)
  await finish()
  expect(await journal().queuedMessages.pauses()).toContainEqual(
    expect.objectContaining({ reason: 'failed' })
  )
})

it('allows edits, context usage and incoming mail while resuming', async () => {
  const finish = await seedQueue([hostTestMessage('draft')])
  const { itemId } = await finish()
  const j = journal()
  const [card] = await j.queuedMessages.list()
  beforeResumeWrite(async () => {
    const turn = await j.reads.item(itemId)
    if (turn?.body.kind !== 'turn') {
      throw new Error('missing turn')
    }
    await j.appendItem(
      { provider: 'codex', threadId: HOST_TEST_THREAD, turnId: 'running-turn', ordinal: 0 },
      { ...turn.body, contextUsage: { window: { tokens: 8000, capturedAt: HOST_TEST_NOW } } },
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    expect(
      await j.queuedMessages.update({
        messageId: card!.messageId,
        expectedBodyFingerprint: card!.fingerprint,
        text: 'edited'
      })
    ).toMatchObject({ status: 'updated' })
    await j.queuedMessages.insert({
      messageId: hostTestOperationId(),
      body: {
        ...hostTestMessage('mail'),
        from: { kind: 'agent', senders: [], orchestration: null }
      },
      deliveryMode: 'queue',
      unattended: true
    })
  })
  expect(await rig!.resume()).toMatchObject(resumed)
})

it.each(['alpha', 'omega'])('compares the winner when %s joins a tied position', async (name) => {
  const finish = await seedQueue([hostTestMessage('draft')])
  await finish()
  const j = journal()
  await appendUsageLimitedTurn(j, { fence: 1, name, resetsAt: null })
  await appendUsageLimitedTurn(j, { fence: 1, name: 'middle', resetsAt: null })
  beforeResumeWrite(() =>
    withTestAgentSessionDatabase(rig!.root, (db) => {
      const position = 'sequence, sequence_index, queue_failed_at'
      const tie = db.prepare(`UPDATE journal_items SET (${position})=(
        SELECT ${position} FROM journal_items WHERE session_id=? AND item_id=?
      ) WHERE session_id=? AND item_id=?`)
      const middle = agentJournalSubmissionKey('middle')
      expect(tie.run(SESSION, middle, SESSION, agentJournalSubmissionKey(name)).changes).toBe(1)
    })
  )
  expect(await rig!.resume()).toMatchObject(name === 'omega' ? superseded : resumed)
})

it.each(['close', 'restart'] as const)('checks a backdated %s below restart', async (cause) => {
  await seedQueue([hostTestMessage('held')])
  const j = journal()
  await j.appendQueueReopen(1, 'close')
  const middle = await j.appendQueueReopen(1, 'restart')
  await j.appendQueueReopen(1, 'restart')
  beforeResumeWrite(() => j.appendQueueReopen(1, cause, middle.sequence))
  expect(await rig!.resume()).toMatchObject(cause === 'close' ? superseded : resumed)
})

it('allows a pending input behind a usage-limited command', async () => {
  const finish = await seedQueue([hostTestMessage('draft')])
  await finish()
  const j = journal()
  await appendUsageLimitedTurn(j, { fence: 1, name: 'prior-limit', resetsAt: null })
  await j.appendItem(
    { provider: 'orca', clientMessageId: 'compact-entry' },
    { ...hostTestMessage('/compact'), command: { name: 'compact' } },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await appendUsageLimitedTurn(j, {
    fence: 1,
    name: 'compact:limited',
    userItemId: agentJournalSubmissionKey('compact-entry'),
    resetsAt: null
  })
  expect(await j.reads.usageLimitCut()).toMatchObject({
    turnItemId: agentJournalSubmissionKey('prior-limit')
  })
  beforeResumeWrite(async () => {
    await j.appendSubmission({
      clientMessageId: hostTestOperationId(),
      payloadFingerprint: 'pending',
      body: hostTestMessage('pending'),
      fence: 1
    })
    expect(await j.reads.usageLimitCut()).toBeNull()
  })
  expect(await rig!.resume()).toMatchObject(resumed)
})

it('admits all 51 published cards once and preserves byte-for-byte text order', async () => {
  const texts = Array.from({ length: 51 }, (_, index) => `line ${index + 1}`)
  const finish = await seedQueue(texts.map(hostTestMessage))
  await finish()
  expect(await rig!.queuePause()).toEqual({ reason: 'failed' })
  const batch = await snapshot()
  expect(batch.messageIds).toHaveLength(51)
  const clientMessageId = hostTestOperationId()
  const accepted = { ok: true, value: { clientMessageId } }
  expect(await sendAll(batch, clientMessageId)).toMatchObject({ ...accepted, replayed: false })
  await eventually(() => expect(rig!.dispatch).toHaveBeenCalledTimes(2))
  expect(rig!.dispatch.mock.calls[1]![0]).toMatchObject({
    clientMessageId,
    body: {
      blocks: [
        {
          type: 'text',
          text: texts.map((line, index) => `Queued ${index + 1}\n\n${line}`).join('\n\n---\n\n')
        }
      ]
    }
  })
  expect(await rig!.drafts()).toEqual([])
  await rig!.settleAccepted(clientMessageId, 'batch')
  expect(await sendAll(batch, clientMessageId)).toMatchObject({ ...accepted, replayed: true })
  expect(rig!.dispatch).toHaveBeenCalledTimes(2)
})

it.each(['idle', 'live'])('%s restores rejected cards in order for retry', async (mode) => {
  const image = { type: 'image-ref' as const, path: '/fixture/picture.png' }
  const secondImage = { type: 'image-ref' as const, path: '/fixture/second.png' }
  const skill = { name: 'review', path: '/fixture/review/SKILL.md' }
  const finish = await seedQueue([
    { ...hostTestMessage(''), blocks: [image] },
    {
      ...hostTestMessage(''),
      blocks: [
        { type: 'text', text: 'check [Image #1]' },
        { type: 'text', text: 'this with $review' },
        secondImage
      ],
      typedBy: {
        by: 'device',
        deviceId: 'fixture-device',
        account: 'Jamie',
        accountId: 'fixture-account',
        own: false
      },
      skills: [skill]
    }
  ])
  if (mode === 'idle') {
    await finish()
  }
  const batch = mode === 'idle' ? await snapshot() : await liveBatch()
  const before = await journal().queuedMessages.list()
  rig!.dispatch.mockResolvedValueOnce({
    state: 'rejected',
    ...agentSessionFailureWords(agentSessionFailureFact('attachmentInvalid'), {
      surface: 'rejection'
    })
  })
  const id = hostTestOperationId()
  expect(await sendAll(batch, id)).toMatchObject({ ok: true })
  await eventually(async () =>
    expect(await rig!.drafts()).toEqual(
      batch.messageIds.map((messageId) => ({ messageId, state: 'returned' }))
    )
  )
  expect(rig!.dispatch.mock.calls[1]![0].body).toMatchObject({
    blocks: [
      { type: 'text', text: 'Queued 1\n\n' },
      image,
      {
        type: 'text',
        text: '\n\n---\n\nQueued 2 (from Jamie)\n\ncheck [Image #2]\nthis with $review'
      },
      secondImage
    ],
    skills: [skill]
  })
  const body = rig!.dispatch.mock.calls[1]![0].body
  expect(typedOnAnotherDevice({ body })).toBe(true)
  expect(await journal().queuedMessages.list()).toMatchObject(
    before.map(({ body, messageId, position }) => ({ body, messageId, position }))
  )
  expect(rig!.dispatch).toHaveBeenCalledTimes(2)
  expect(await rig!.sendNow(batch.messageIds[0]!)).toMatchObject({ ok: true })
  await eventually(() => expect(rig!.dispatch).toHaveBeenCalledTimes(3))
  expect(rig!.dispatch.mock.calls[2]![0].body.blocks).toEqual([image])
})

it.each(['idle', 'live'])('%s keeps uncertain batches consumed on replay', async (mode) => {
  const finish = await seedQueue(['one', 'two'].map(hostTestMessage))
  if (mode === 'idle') {
    await finish()
  }
  rig!.dispatch.mockResolvedValueOnce({ state: 'unknown', reason: 'fixture acknowledgement lost' })
  const batch = mode === 'idle' ? await snapshot() : await liveBatch()
  const id = hostTestOperationId()
  expect(await sendAll(batch, id)).toMatchObject({ ok: true })
  await eventually(async () => expect((await rig!.submission(id))?.dispatchState).toBe('unknown'))
  await rig!.resume()
  expect(await rig!.drafts()).toEqual([])
  expect(await sendAll(batch, id)).toMatchObject({
    ok: true,
    replayed: true,
    value: { clientMessageId: id }
  })
  expect(rig!.dispatch).toHaveBeenCalledTimes(2)
})

it.each(['delete', 'edit', 'resume'] as const)(
  'refuses a stale snapshot after %s wins',
  async (change) => {
    const finish = await seedQueue(['one', 'two', 'three'].map(hostTestMessage))
    await finish()
    const batch = await snapshot()
    const first = batch.messageIds[0]!
    if (change === 'delete') {
      expect(await rig!.deleteQueued(first)).toMatchObject({ ok: true, value: { deleted: true } })
    } else if (change === 'edit') {
      const row = (await journal().queuedMessages.get(first))!
      expect(
        await journal().queuedMessages.update({
          messageId: first,
          expectedBodyFingerprint: row.fingerprint,
          text: 'edited'
        })
      ).toMatchObject({ status: 'updated' })
    } else {
      expect(await rig!.resume()).toMatchObject({ ok: true, value: { resumed: true } })
    }
    expect(await sendAll(batch)).toMatchObject({
      ok: false,
      refusal: { message: 'The queue changed. Check the latest messages and try again.' }
    })
  }
)

it('binds the ordered sources and one durable receipt to the requested turn', async () => {
  const finish = await seedQueue(['one', 'two'].map(hostTestMessage))
  const batch = await liveBatch()
  const attempt = queueBatchAttempt(batch, null, hostTestOperationId)
  const id = attempt.operationId
  const replacement = { ...batch, liveTurnId: 'another' }
  expect(queueBatchAttempt(replacement, attempt, hostTestOperationId).operationId).not.toBe(id)
  const request = batchRequest(rig!, batch, id)
  const accepted = (replayed: boolean) => ({ ok: true, replayed, value: { clientMessageId: id } })
  expect(await request()).toMatchObject(accepted(false))
  await eventually(() => expect(rig!.dispatch).toHaveBeenCalledTimes(2))
  expect(rig!.dispatch.mock.calls[1]![0].body.blocks).toEqual([
    { type: 'text', text: 'Queued 1\n\none\n\n---\n\nQueued 2\n\ntwo' }
  ])
  await rig!.settleAccepted(id, 'batch')
  await finish()
  await rig!.restartHostProcess()
  expect(await request()).toMatchObject(accepted(true))
  expect(await sendAll(replacement, id)).toMatchObject({
    ok: false,
    refusal: { code: 'agent_session_operation_conflict' }
  })
  await withTestAgentSessionDatabase(rig!.root, (db) => {
    const sql =
      "SELECT json_extract(facts_json,'$.admission.batchMessageIds') AS sources,(SELECT count(*) FROM agent_session_operations WHERE operation_id=?) AS receipts FROM journal_submission_attempts WHERE message_id=?"
    expect(db.prepare(sql).all(id, id)).toEqual([
      { sources: JSON.stringify(batch.messageIds), receipts: 1 }
    ])
  })
  expect(rig!.dispatch).toHaveBeenCalledTimes(2)
})

const refused = (reason: keyof typeof QUEUE_BATCH_BLOCK_COPY) => ({
  ok: false,
  refusal: { message: QUEUE_BATCH_BLOCK_COPY[reason] }
})

it('rejects a replaced turn at the same fence and revision and rejects a reordered list', async () => {
  await seedQueue(['one', 'two'].map(hostTestMessage))
  const batch = await liveBatch()
  await leaveUnfinishedWork(rig!)
  expect(await snapshot()).toEqual({ revision: batch.revision, messageIds: batch.messageIds })
  const reordered = {
    ...batch,
    liveTurnId: 'unfinished',
    messageIds: batch.messageIds.toReversed()
  }
  for (const stale of [batch, reordered]) {
    expect(await sendAll(stale)).toMatchObject(refused('changed'))
  }
  expect(await sendAll({ ...batch, liveTurnId: 'unfinished' })).toMatchObject({ ok: true })
})

it.each('ended,changed,provider changed,replacement,refused,lost,Pi settling,Pi retry'.split(','))(
  'keeps an admitted batch bound through enqueue when the turn or reply is %s',
  async (scenario) => {
    const finish = await seedQueue(['one', 'two'].map(hostTestMessage))
    const batch = await liveBatch()
    const id = hostTestOperationId()
    const writes: unknown[] = []
    const child = rig!.host.collaboratorsForTests().sessions.get(SESSION)!.child
    rig!.dispatch.mockImplementationOnce(async (input) => {
      if (scenario === 'ended') {
        await finish('success')
      }
      if (scenario === 'changed') {
        await leaveUnfinishedWork(rig!)
      }
      if (scenario === 'replacement') {
        await input.admitFreshInput!(
          () => ({ kind: 'acquire', reason: 'tools' }),
          undefined,
          'steer'
        )
      }
      const retry = scenario === 'Pi retry'
      if (scenario === 'Pi settling' || retry) {
        const settled = Promise.withResolvers<Awaited<ReturnType<typeof dispatchPiRpcMessage>>>()
        const lane = { openTurnId: batch.liveTurnId }
        const noop = () => {}
        const turns = new PiRpcTurns({
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: adopted turn remains open while the idle observation is held.
          lane: lane as PiRpcSession['lane'],
          generation: 'g',
          request: () => new Promise(() => {}),
          send: async () => {
            writes.push('prompt')
            turns.receive({
              type: 'response',
              command: 'prompt',
              success: false,
              error: 'No API key found for Pi'
            })
            turns.receive({ type: 'agent_settled' })
          },
          settled: (_, outcome) => settled.resolve(outcome),
          idle: noop,
          showsIdleRow: () => false,
          failed: noop
        })
        turns.markAdopted(batch.liveTurnId)
        const session = {
          lane,
          turns,
          connection: { closed: false },
          optionProof: { current: new Map() },
          submit: turns.submit.bind(turns)
        }
        const piInput = retry
          ? input
          : { ...input, beforeDispatch: async () => turns.receive({ type: 'agent_settled' }) }
        const outcome = await dispatchPiRpcMessage(
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: text-only dispatch uses the real turn and prompt queues without a child.
          session as unknown as PiRpcSession,
          piInput,
          recordingStructuredAgentSessionLogger().logger,
          () => true
        )
        return outcome.state === 'admitted' ? settled.promise : outcome
      }
      const activeTurnIds = new Set([scenario === 'provider changed' ? 'B' : batch.liveTurnId])
      const request = async (method: string, params?: { expectedTurnId?: string }) => {
        writes.push([method, params?.expectedTurnId])
        activeTurnIds.clear()
        activeTurnIds.add('B')
        throw scenario === 'lost'
          ? new Error('transport lost')
          : new CodexAppServerRequestError(method, -32600, 'turn replaced', undefined)
      }
      const codex = {
        threadId: 'thread',
        options: new Map(),
        activeTurnIds,
        dispatchEchoes: createCodexDispatchEchoes(),
        turnOpenWaits: createCodexTurnOpenWaits(),
        connection: { request }
      }
      return dispatchCodexTurn(codex, input, undefined)
    })
    expect(await sendAll(batch, id)).toMatchObject({ ok: true })
    await expectPreviousOrcaOpens(id)
    const lost = scenario === 'lost'
    const outcome = lost
      ? { dispatchState: 'unknown' }
      : { dispatchState: 'rejected', rejection: { neverReachedAgent: true } }
    await eventually(async () => expect(await rig!.submission(id)).toMatchObject(outcome))
    const expected = lost || scenario === 'refused' ? [['turn/steer', batch.liveTurnId]] : []
    expect(writes).toEqual(scenario === 'Pi retry' ? ['prompt'] : expected)
    const drafts = lost
      ? []
      : batch.messageIds.map((messageId) => ({ messageId, state: 'returned' }))
    expect(await rig!.drafts()).toEqual(drafts)
    expect(rig!.host.collaboratorsForTests().sessions.get(SESSION)!.child).toBe(child)
  }
)
