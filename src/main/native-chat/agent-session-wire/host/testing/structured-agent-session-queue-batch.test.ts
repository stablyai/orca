import { stageTarget } from './structured-agent-session-staged-target.test-fixture'
import { liveInputNotDelivered } from '../../providers/structured-agent-session-dispatch-input'
import { PiRpcTurns } from '../../../../pi/rpc/rpc-turns'
import { dispatchPiRpcMessage } from '../../../../pi/rpc/rpc-message-dispatch'
import type { PiRpcSession } from '../../../../pi/rpc/rpc-session'
import { recordingStructuredAgentSessionLogger } from './structured-agent-session-logger.test-fixture'
import { dispatchCodexTurn } from '../../../../codex/structured/turns/codex-structured-turn-start'
import { createCodexDispatchEchoes } from '../../../../codex/structured/turns/codex-structured-dispatch-echo'
import { createCodexTurnOpenWaits } from '../../../../codex/structured/turns/codex-structured-turn-open-wait'
import { CodexAppServerRequestError } from '../../../../codex/app-server/codex-app-server-request-error'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { queueBatchAttempt } from '#shared/agent-session/view/structured-agent-session-queue-batch'
import { batchRequest, openBatchTurn } from './structured-agent-session-queue-batch.test-fixture'
import { withTestAgentSessionDatabase } from '../../../../runtime/agent-session/records/agent-session-record-store-persistence.test-fixture'
import {
  QueuedMessageAdmissionUnavailableError,
  QueuedMessageNotOwedError
} from '../../../agent-session-journal/queued-messages/queued-message-consume-error'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { typedOnAnotherDevice } from '../../../../bots/turns/bot-typed-in-orca'
import {
  QUEUE_BATCH_BLOCK_COPY,
  type AgentSessionQueueBatch
} from '#shared/agent-session/requests/agent-session-queued-message-wire'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as SESSION,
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

it('keeps a refused Send All member returned when its individual retry never writes', async () => {
  const finish = await seedQueue(['X', 'Y'].map(hostTestMessage))
  const batch = await liveBatch()
  rig!.dispatch.mockResolvedValueOnce({
    state: 'rejected',
    ...agentSessionFailureWords(agentSessionFailureFact('attachmentInvalid'), {
      surface: 'rejection'
    })
  })
  await sendAll(batch)
  const both = batch.messageIds.map((messageId) => ({ messageId, state: 'returned' }))
  await eventually(async () => expect(await rig!.drafts()).toEqual(both))
  await finish('success')
  rig!.dispatch.mockResolvedValueOnce(liveInputNotDelivered())
  const retry = hostTestOperationId()
  await rig!.sendNow(batch.messageIds[1]!, retry)
  await eventually(async () =>
    expect((await rig!.submission(retry))?.dispatchState).toBe('rejected')
  )
  expect(await rig!.drafts()).toEqual(both)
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

it('requeues refused automations once while another answer runs', async () => {
  const finish = await seedQueue(
    ['first', 'second'].map((text) => ({
      ...hostTestMessage(text),
      origin: 'automation-run' as const
    })),
    () => ({ unattended: true, options: { model: 'refused' } }),
    {
      hostDeps: {
        resolveSwitchAccountHome: async () => ({
          variable: 'CLAUDE_CONFIG_DIR',
          path: '/private-fixture/claude'
        })
      },
      restartable: true,
      probeOwner: async () => ({ outcome: 'pid-absent' })
    },
    'initial'
  )
  const current = rig!
  const rejection = {
    state: 'rejected' as const,
    ...agentSessionFailureWords(agentSessionFailureFact('modelUnavailable'), {
      surface: 'rejection'
    })
  }
  current.dispatch.mockResolvedValueOnce(rejection).mockResolvedValueOnce(rejection)
  await finish('success')
  await eventually(async () =>
    expect((await current.drafts()).map((c) => c.state)).toEqual(['returned', 'returned'])
  )
  const bodies = ['first', 'second'].map((text) => [
    {
      type: 'text',
      text: `[Orca sent this automation run. No person sent a new message.]\n\n${text}`
    }
  ])
  expect(current.dispatch.mock.calls.slice(1).map(([input]) => input.body.blocks)).toEqual(bodies)
  const end = await openBatchTurn(current)
  const batch = await liveBatch()
  const request = batchRequest(current, batch)
  const pressed = await Promise.all([request(), sendAll(batch)])
  expect(pressed.map((r) => r.ok)).toEqual([true, false])
  expect(await request()).toMatchObject({ ok: true, replayed: true })
  const [first, second] = batch.messageIds
  expect(await current.sendNow(first!)).toMatchObject({
    ok: true,
    value: { queued: { state: 'waiting' } }
  })
  expect(current.dispatch).toHaveBeenCalledTimes(4)
  await journal().queuedMessages.insert({
    messageId: 'third',
    body: hostTestMessage('third'),
    holdReason: 'send_failed',
    unattended: false,
    deliveryMode: 'queue'
  })
  await end('failure')
  expect(await current.queuePause()).toEqual({ reason: 'failed' })
  await current.store.replaceSessionOptions({
    sessionId: SESSION,
    fence: 1,
    options: { model: 'new-model' },
    now: HOST_TEST_NOW
  })
  current.dispatch.mockResolvedValueOnce(rejection)
  expect(await sendAll(await snapshot())).toMatchObject({ ok: true })
  await eventually(() => expect(current.dispatch.mock.calls[5]?.[0].body.blocks).toEqual(bodies[1]))
  expect(await current.handoff(first!)).toMatchObject({
    dispatchState: 'rejected',
    options: { model: 'new-model' }
  })
  await current.settleAccepted(await current.handoffId(second!), 'second')
  await eventually(() =>
    expect(current.dispatch.mock.calls[6]?.[0].body.blocks).toEqual([
      { type: 'text', text: 'third' }
    ])
  )
  await current.settleAccepted(await current.handoffId('third'), 'third')
  expect(current.dispatch.mock.calls.slice(4).map(([input]) => input.body.blocks)).toEqual([
    ...bodies,
    [{ type: 'text', text: 'third' }]
  ])
  await openBatchTurn(current, 'last')
  const target = { agent: 'claude' as const, options: { model: 'claude-opus-4-8' } }
  expect(await stageTarget(current, target)).toMatchObject({ ok: true })
  expect(await current.sendNow(first!)).toMatchObject({
    ok: true,
    value: { queued: { state: 'waiting' } }
  })
  await current.crashRestartHostFromDisk()
  await current.drafts()
  expect(await journal().queuedMessages.get(first!)).toMatchObject({
    state: 'waiting',
    targetSelection: target
  })
  expect(await current.queuePause()).toEqual({ reason: 'restarted' })
  expect(await current.resume()).toMatchObject({ ok: true, value: { resumed: true } })
  await eventually(() => expect(current.dispatch).toHaveBeenCalledTimes(9))
  expect(current.store.getRecord(SESSION)?.provider).toBe(target.agent)
  expect(await current.handoff(first!)).toMatchObject({
    targetSelection: target,
    options: target.options
  })
})

it('keeps a stale Retry from interrupting a running turn until Send now', async () => {
  await seedQueue([hostTestMessage('personal')], undefined, {
    hostDeps: {
      resolveSwitchAccountHome: async () => ({
        variable: 'CLAUDE_CONFIG_DIR',
        path: '/private-fixture/claude'
      })
    }
  })
  const current = rig!
  const { messageId } = (await publishedCards())[0]!
  await journal().queuedMessages.returnStopped([messageId])
  expect(await stageTarget(current, { agent: 'claude' })).toMatchObject({ ok: true })
  const [card] = await publishedCards()
  const fields = { messageId, ...(card?.retry && { retry: true as const }) }
  for (const callerKey of ['first', 'second']) {
    const envelope = current.envelope(
      fields,
      'agentSession.queuedMessageSend',
      hostTestOperationId()
    )
    expect(
      await current.host.queued.queuedMessageSend({ callerKey }, { envelope, ...fields })
    ).toMatchObject({
      ok: true,
      value: { queued: { state: 'waiting' } }
    })
    expect(current.interruptTurn).not.toHaveBeenCalled()
  }
  expect(await current.sendNow(messageId)).toMatchObject({ ok: true })
  await eventually(() => expect(current.interruptTurn).toHaveBeenCalledTimes(1))
})

it.each(['success', 'failure'] as const)(
  'takes back a card whose author lost the chat instead of running it, after a turn’s %s',
  async (outcome) => {
    const by = (accountId: string) => ({
      ...hostTestMessage(accountId),
      typedBy: { by: 'device' as const, deviceId: accountId, accountId, share: true as const }
    })
    const finish = await seedQueue([by('usr_gone'), by('usr_here'), by('usr_too')], undefined, {
      hostDeps: {
        assertQueuedMessageAllowed: (_session, messageId, typedBy) => {
          if (typedBy?.by === 'device' && typedBy.accountId === 'usr_gone') {
            throw new QueuedMessageNotOwedError(messageId, 'stale')
          }
        }
      }
    })
    await finish(outcome)
    const waiting = async () => (await snapshot()).messageIds.length
    if (outcome === 'failure') {
      // The failure holds the queue, so the owner presses Send all.
      expect(await sendAll(await snapshot())).toMatchObject({
        ok: false,
        refusal: { message: QUEUE_BATCH_BLOCK_COPY.changed }
      })
      expect(await waiting()).toBe(2)
      expect(await sendAll(await snapshot())).toMatchObject({ ok: true })
    }
    const handedOver = () => JSON.stringify(rig!.dispatch.mock.calls)
    await eventually(() => expect(handedOver()).toContain('usr_here'))
    expect(handedOver()).not.toContain('usr_gone')
    expect(JSON.stringify(await journal().queuedMessages.list())).not.toContain('usr_gone')
  }
)

it('leaves a Send all as it is while nobody can say whether a teammate may still be in the chat', async () => {
  let readable = false
  const asked = vi.fn((..._card: [string, string, unknown]) => {
    if (!readable) {
      throw new QueuedMessageAdmissionUnavailableError(new Error('busy'))
    }
  })
  const typedBy = { by: 'device', deviceId: 'd-1', accountId: 'usr_mate', share: true } as const
  const bodies = [hostTestMessage('owner'), { ...hostTestMessage('mate'), typedBy }]
  const hostDeps = { assertQueuedMessageAllowed: asked }
  const finish = await seedQueue(bodies, undefined, { hostDeps })
  await finish()
  const batch = await snapshot()
  const before = await journal().queuedMessages.list()
  asked.mockClear()
  expect(await sendAll(batch)).toMatchObject({ ok: false })
  expect(await journal().queuedMessages.list()).toEqual(before)
  readable = true
  expect(await sendAll(batch)).toMatchObject({ ok: true })
  // The owner's own message is never asked about.
  expect(asked).toHaveBeenCalledTimes(2)
  expect(asked).toHaveBeenCalledWith(SESSION, batch.messageIds[1], expect.objectContaining(typedBy))
  expect(asked).not.toHaveBeenCalledWith(SESSION, batch.messageIds[0], undefined)
})

it.each(['while the usage limit is read', 'just before it is stored'] as const)(
  'runs nothing of a teammate who loses the chat during a Send all, %s',
  async (when) => {
    let shared = true
    const typedBy = { by: 'device', deviceId: 'd-1', accountId: 'usr_mate', share: true } as const
    const bodies = [hostTestMessage('owner'), { ...hostTestMessage('mate'), typedBy }]
    const finish = await seedQueue(bodies, undefined, {
      hostDeps: {
        assertQueuedMessageAllowed: (_session, messageId) => {
          if (!shared) {
            throw new QueuedMessageNotOwedError(messageId, 'stale')
          }
        }
      }
    })
    await finish()
    const batch = await snapshot()
    const { queuedMessages, reads } = journal()
    const limitCut = reads.usageLimitCut.bind(reads)
    const append = journal().appendQueueBatch.bind(journal())
    if (when === 'just before it is stored') {
      // The last write is the one that stores a batch with a teammate's message.
      vi.spyOn(journal(), 'appendQueueBatch').mockImplementation((...args) => {
        shared = args.at(-1) !== true
        return append(...args)
      })
    } else {
      vi.spyOn(reads, 'usageLimitCut').mockImplementationOnce(async (...args) => {
        const cut = await limitCut(...args)
        shared = false
        return cut
      })
    }
    const sent = rig!.dispatch.mock.calls.length
    expect(await sendAll(batch)).toMatchObject({
      ok: false,
      refusal: { message: QUEUE_BATCH_BLOCK_COPY.changed }
    })
    expect(shared).toBe(false)
    expect((await queuedMessages.list()).map(({ messageId }) => messageId)).toEqual([
      batch.messageIds[0]
    ])
    expect(rig!.dispatch.mock.calls.length).toBe(sent)
  }
)

it('reads no queue for a Send all without a teammate’s message', async () => {
  const finish = await seedQueue(['one', 'two'].map(hostTestMessage))
  await finish()
  const batch = await snapshot()
  const { queuedMessages } = journal()
  const listed = vi.spyOn(queuedMessages, 'list')
  const appended = vi.spyOn(journal(), 'appendQueueBatch')
  expect(await sendAll(batch)).toMatchObject({ ok: true })
  expect(appended).toHaveBeenCalledTimes(1)
  expect(listed).not.toHaveBeenCalled()
})
