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
import { AgentSessionAcquisitionRefusal } from '../../providers/structured-agent-session-adapter-errors'
import { retryRequest } from './structured-agent-session-writer-retry.test-fixture'
import * as relays from '../../../../provider-relay/app-provider-relays'
import { withTestAgentSessionDatabase } from '../../../../runtime/agent-session/records/agent-session-record-store-persistence.test-fixture'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import { typedOnAnotherDevice } from '../../../../bots/bot-typed-in-orca'
import {
  QUEUE_BATCH_BLOCK_COPY,
  type AgentSessionQueueBatch
} from '../../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import {
  HOST_TEST_SESSION as SESSION,
  hostTestMessage,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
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
          text: texts.map((line, index) => `Queued #${index + 1}\n\n${line}`).join('\n\n---\n\n')
        }
      ]
    }
  })
  expect(await rig!.drafts()).toEqual([])
  await rig!.settleAccepted(clientMessageId, 'batch')
  expect(await sendAll(batch, clientMessageId)).toMatchObject({ ...accepted, replayed: true })
  expect(rig!.dispatch).toHaveBeenCalledTimes(2)
})

it('keeps a Bot writer refusal out of Send all and rejects an unproven individual handoff', async () => {
  const finish = await seedQueue(['first', 'second'].map(hostTestMessage), undefined, {
    hostDeps: { isBotHome: () => true }
  })
  await finish()
  const batch = await snapshot()
  rig!.dispatch.mockResolvedValueOnce({
    state: 'rejected',
    ...agentSessionFailureWords(agentSessionFailureFact('conversationOpenElsewhere'), {
      surface: 'rejection'
    })
  })
  expect(await sendAll(batch)).toMatchObject({ ok: true })
  const returned = batch.messageIds.map((messageId) => ({ messageId, state: 'returned' }))
  await eventually(async () => expect(await rig!.drafts()).toEqual(returned))
  expect(await sendAll(await snapshot())).toMatchObject({
    ok: false,
    refusal: { code: 'agent_session_operation_invalid', message: QUEUE_BATCH_BLOCK_COPY.separate }
  })
  expect(await rig!.sendNow(batch.messageIds[0]!)).toMatchObject({
    ok: false,
    refusal: { code: 'agent_session_operation_invalid' }
  })
  expect(await rig!.drafts()).toEqual(returned)
})

async function queueBotBatch(agents: readonly ('claude' | 'codex')[]) {
  const current = (rig = await createQueuedMessageTestRig({
    restartable: true,
    location: {
      executionHostId: 'local',
      workspaceId: 'folder:bot',
      workspaceKind: 'folder',
      wslDistro: null
    },
    hostDeps: { isBotHome: () => true, isProviderSwitchReleased: () => true }
  }))
  const running = await current.workingSend()
  const ids: string[] = []
  for (const agent of agents) {
    const result = await current.send(`draft ${ids.length}`, 'queue-if-active', {
      targetSelection: { agent }
    }).result
    if (!result.ok || !('queued' in result.value)) {
      throw new Error('Expected a queued draft')
    }
    ids.push(result.value.queued.messageId)
  }
  await journal().markQueueReopen(current.store.getConversation(SESSION)!.currentFence, 'close')
  await current.settleAccepted(running, 'opening')
  return { current, ids }
}

async function returnedBotBatch() {
  const { current, ids } = await queueBotBatch(['codex', 'codex'])
  await current.host.serialize(SESSION, () =>
    current.host
      .collaboratorsForTests()
      .lifetime.stopAgent(SESSION, { cause: 'evict', resting: true })
  )
  vi.spyOn(current.adapter, 'open').mockRejectedValueOnce(
    new AgentSessionAcquisitionRefusal('busy', 'conversationOpenElsewhere')
  )
  const batchId = hostTestOperationId()
  expect(await sendAll(await snapshot(), batchId)).toMatchObject({ ok: true })
  await eventually(async () =>
    expect(await current.drafts()).toEqual(
      ids.map((messageId) => ({ messageId, state: 'returned' }))
    )
  )
  const refusedBatch = (await current.submission(batchId))!
  expect(refusedBatch.handedOverAt).toBeUndefined()
  return { current, ids, batchId, fence: refusedBatch.fence }
}

it('retries each returned batch member when accepting the first advances the lease', async () => {
  const { current, ids, fence } = await returnedBotBatch()
  for (const id of ids) {
    const retry = await retryRequest(current, id)
    const operation = retry.envelope.clientOperationId
    expect(await current.host.queuedMessageSend(QUEUED_RIG_CALLER, retry)).toMatchObject({
      ok: true
    })
    await eventually(async () =>
      expect((await current.submission(operation))?.handedOverAt).toBeDefined()
    )
    await current.settleAccepted(operation, id)
    expect(current.store.getConversation(SESSION)!.currentFence).toBeGreaterThan(fence)
  }
  expect(await current.drafts()).toEqual([])
})

it('never uses another batch member’s destination after a lease change', async () => {
  const { current, ids, batchId, fence } = await returnedBotBatch()
  const next = await current.workingSend({ fence })
  await current.settleAccepted(next, 'next-turn')
  expect(current.store.getConversation(SESSION)!.currentFence).toBeGreaterThan(fence)
  const request = await retryRequest(current, ids[0]!)
  await withTestAgentSessionDatabase(current.root, (db) => {
    const change = db
      .prepare(`UPDATE journal_submission_attempts
      SET facts_json=json_replace(facts_json, '$.admission.batchWriterTargets[0]',
        json_extract(facts_json, '$.admission.batchWriterTargets[1]'))
      WHERE message_id=? AND json_extract(facts_json, '$.admission.batchWriterTargets[0]')
        <> json_extract(facts_json, '$.admission.batchWriterTargets[1]')`)
      .run(batchId)
    expect(Number(change.changes)).toBe(1)
  })
  expect(await current.host.queuedMessageSend(QUEUED_RIG_CALLER, request)).toMatchObject({
    ok: false,
    refusal: { code: 'agent_session_operation_invalid' }
  })
  expect(await current.submission(request.envelope.clientOperationId)).toBeUndefined()
  expect(await current.drafts()).toEqual(ids.map((messageId) => ({ messageId, state: 'returned' })))
})

it('keeps the entire batch intact when a later run would merge writer-bound drafts', async () => {
  const { current, ids } = await queueBotBatch(['claude', 'codex', 'codex'])
  const before = await publishedCards()
  expect(before.map((card) => card.messageId)).toEqual(ids)
  const drafts = () => Promise.all(ids.map((id) => journal().queuedMessages.getForSend(id)))
  const originals = await drafts()
  expect(originals.map((row) => row.hasWriterTarget)).toEqual([false, true, true])

  // A client can send the valid batch revision even if a newer UI hides Send all.
  const op = hostTestOperationId()
  expect(await sendAll({ revision: before[0]!.batchRevision!, messageIds: ids }, op)).toMatchObject(
    refused('separate')
  )
  expect(before[0]?.batchBlock).toBe('separate')
  expect(await current.submission(op)).toBeUndefined()
  expect(await drafts()).toEqual(originals)
  expect(await publishedCards()).toEqual(before)
})

it.each(['idle', 'live'])('%s restores rejected cards in order for retry', async (mode) => {
  const image = { type: 'image-ref' as const, path: '/fixture/picture.png' }
  const skill = { name: 'review', path: '/fixture/review/SKILL.md' }
  const finish = await seedQueue([
    { ...hostTestMessage(''), blocks: [image] },
    {
      ...hostTestMessage(''),
      blocks: [
        { type: 'text', text: 'check' },
        { type: 'text', text: 'this with $review' }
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
      { type: 'text', text: 'Queued #1\n\n' },
      image,
      { type: 'text', text: '\n\n---\n\nQueued #2 (from Jamie)\n\ncheck\nthis with $review' }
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

it('sends returned cards without options superseded by a provider switch', async () => {
  const finish = await seedQueue(
    ['one', 'two'].map(hostTestMessage),
    (index) => ({
      options: { model: index === 0 ? 'old-model-a' : 'old-model-b' }
    }),
    {
      hostDeps: {
        isProviderSwitchReleased: () => true,
        resolveSwitchAccountHome: async () => ({
          variable: 'CLAUDE_CONFIG_DIR',
          path: '/fixture/claude'
        })
      }
    }
  )
  await finish()
  const current = rig!
  const { messageIds } = await snapshot()
  for (const id of messageIds) {
    current.dispatch.mockResolvedValueOnce({
      state: 'rejected',
      ...agentSessionFailureWords(agentSessionFailureFact('providerRejected'), {
        surface: 'rejection'
      })
    })
    expect(await current.sendNow(id)).toMatchObject({ ok: true })
    await eventually(async () =>
      expect((await journal().queuedMessages.get(id))?.state).toBe('returned')
    )
  }
  const switchSend = current.send('Switch to Claude', undefined, {
    fence: 1,
    targetSelection: { agent: 'claude' }
  })
  expect(await switchSend.result).toMatchObject({ ok: true })
  await eventually(() => expect(current.dispatch).toHaveBeenCalledTimes(4))
  await current.settleAccepted(current.dispatch.mock.calls[3]![0].clientMessageId, 'turn-switch')
  expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
  expect(await sendAll(await snapshot())).toMatchObject({ ok: true })
  await eventually(() => expect(current.dispatch).toHaveBeenCalledTimes(5))
  expect(current.dispatch.mock.calls[4]![0].executionOptions?.model).toBeUndefined()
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

it.each([
  ['a provider hold', 'A queued message is held and must be sent on its own.', 'held'],
  ['a slash command', 'Queued slash commands must be sent on their own.', 'command'],
  ['different settings', 'Queued messages use different settings.', 'settings'],
  ['separate delivery', 'A queued message must be delivered separately.', 'separate'],
  ['an edit lease', 'Finish editing the queued message before sending the queue.', 'editing']
])('leaves the whole backlog waiting with %s', async (scenario, message, block) => {
  const finish = await seedQueue(
    [hostTestMessage('one'), hostTestMessage(scenario === 'a slash command' ? '/compact' : 'two')],
    (index) =>
      index === 0
        ? {}
        : {
            ...(scenario === 'a provider hold' ? { holdReason: 'provider_switch' } : {}),
            ...(scenario === 'different settings'
              ? { options: { model: 'default', effort: 'high' } }
              : {}),
            ...(scenario === 'separate delivery'
              ? {
                  unattended: true,
                  body: {
                    ...hostTestMessage('automation delivery'),
                    origin: 'automation-run' as const
                  }
                }
              : {})
          }
  )
  await finish()
  if (scenario === 'an edit lease') {
    const row = (await journal().queuedMessages.list())[0]!
    expect(
      await journal().queuedMessages.editLeases.acquire(
        { callerKey: 'other-device', editId: 'edit-1' },
        { messageId: row.messageId, fingerprint: row.fingerprint }
      )
    ).toMatchObject({ status: 'held' })
  }
  expect((await publishedCards())[0]).toMatchObject({ batchBlock: block })
  const batch = await snapshot()
  expect(await sendAll(batch)).toMatchObject({ ok: false, refusal: { message } })
  expect((await snapshot()).messageIds).toEqual(batch.messageIds)
  if (scenario === 'an edit lease') {
    await journal().queuedMessages.editLeases.release(
      { callerKey: 'other-device', editId: 'edit-1' },
      batch.messageIds[0]!
    )
    expect((await publishedCards())[0]).toMatchObject({ batchRevision: batch.revision })
    expect((await publishedCards())[0]).not.toHaveProperty('batchBlock')
  }
  expect(rig!.dispatch).toHaveBeenCalledTimes(1)
})

it('refuses the whole queue while the agent is active', async () => {
  await seedQueue(['one', 'two'].map(hostTestMessage))
  expect(await sendAll(await snapshot())).toMatchObject({
    ok: false,
    refusal: { message: 'Wait for the agent to finish before sending the queue.' }
  })
  expect(rig!.dispatch).toHaveBeenCalledTimes(1)
})

it('preserves the queue while an approval owns the input', async () => {
  await seedQueue(['one', 'two'].map(hostTestMessage))
  await leaveUnfinishedWork(rig!, { prompt: true })
  const batch = await snapshot()
  expect(await sendAll(batch)).toMatchObject({
    ok: false,
    refusal: { message: 'Answer the pending request before sending the queue.' }
  })
  expect((await snapshot()).messageIds).toEqual(batch.messageIds)
})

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
    { type: 'text', text: 'Queued #1\n\none\n\n---\n\nQueued #2\n\ntwo' }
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

it('unbinds a refused live batch before the same operation id retries idle', async () => {
  const finish = await seedQueue(['one', 'two'].map(hostTestMessage))
  const id = hostTestOperationId()
  expect(await sendAll(await liveBatch('stale'), id)).toMatchObject(refused('changed'))
  await finish()
  expect(await sendAll(await snapshot(), id)).toMatchObject({
    ok: true,
    value: { clientMessageId: id }
  })
  await eventually(() => expect(rig!.dispatch).toHaveBeenCalledTimes(2))
  expect(rig!.dispatch.mock.calls[1]![0].liveTurnId).toBeUndefined()
})

const blockCopy = (scenario: string): keyof typeof QUEUE_BATCH_BLOCK_COPY =>
  scenario === 'model' || scenario === 'other' || scenario === 'mixed'
    ? 'settings'
    : scenario === 'edit'
      ? 'editing'
      : scenario === 'approval'
        ? 'prompt'
        : scenario === 'stop'
          ? 'stopping'
          : scenario === 'bound card'
            ? 'changed'
            : 'unavailable'
it.each('command,model,other,mixed,edit,approval,stop,detached,opening,bound card,owed'.split(','))(
  'keeps every source when a live batch is blocked by %s',
  async (scenario) => {
    const turnId = scenario === 'command' ? 'compact:fixture' : 'running-turn'
    await seedQueue(
      ['one', 'two'].map(hostTestMessage),
      (index) => ({
        ...(scenario === 'model' ? { options: { model: 'different' } } : {}),
        ...(scenario === 'other' || (scenario === 'mixed' && index === 1)
          ? { targetSelection: { agent: 'claude' } }
          : {}),
        ...(scenario === 'bound card' && index === 1 ? { steerIntoTurnItemId: 'previous' } : {})
      }),
      { hostDeps: { isProviderSwitchReleased: () => true } },
      turnId,
      scenario === 'owed'
    )
    const session = rig!.host.collaboratorsForTests().sessions.get(SESSION)!
    if (scenario === 'edit') {
      const { messageId, fingerprint } = (await journal().queuedMessages.list())[0]!
      await journal().queuedMessages.editLeases.acquire(
        { callerKey: 'other', editId: 'held' },
        { messageId, fingerprint }
      )
    }
    if (scenario === 'approval') {
      await leaveUnfinishedWork(rig!, { prompt: true })
    }
    if (scenario === 'stop') {
      await journal().appendStopEvent({ reason: 'user-stop', turnId }, 1)
    }
    const batch = await liveBatch(scenario === 'approval' ? 'unfinished' : turnId)
    if (scenario === 'detached') {
      vi.spyOn(relays, 'providerRelayMayKeepChat').mockReturnValue(true)
      vi.spyOn(relays, 'providerRelayRunLiveness').mockResolvedValue('unknown')
      session.child = null
    }
    if (scenario === 'opening') {
      session.child!.phase = 'starting'
    }
    const before = await journal().queuedMessages.list()
    expect(await sendAll(batch)).toMatchObject(refused(blockCopy(scenario)))
    expect(await journal().queuedMessages.list()).toEqual(before)
  }
)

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
