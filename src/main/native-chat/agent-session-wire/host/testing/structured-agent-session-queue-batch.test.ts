import { setEnvironmentData } from 'node:worker_threads'
import { identifyThreadDirectory } from '../../../../runtime/agent-session/launch/thread-directory'
import {
  captureThreadAdmission,
  invalidateThreadDirectory
} from '../../../../runtime/agent-session/launch/thread-directory-generation'
import { captureHostStructuredAgentSessionWork } from '../../observations/structured-agent-session-read-work'
import {
  initializeJournalDomainDatabase,
  openJournalDomainDatabase
} from '../../../agent-session-journal/database/journal-domain-database'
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
import * as relays from '../../../../provider-relay/app-provider-relays'
import { withTestAgentSessionDatabase } from '../../../../runtime/agent-session/records/agent-session-record-store-persistence.test-fixture'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import { typedOnAnotherDevice } from '../../../../bots/bot-typed-in-orca'
import {
  QUEUED_MESSAGE_PAUSED_SEND_FAILED,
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
      { type: 'text', text: 'Queued 1\n\n' },
      image,
      { type: 'text', text: '\n\n---\n\nQueued 2 (from Jamie)\n\ncheck\nthis with $review' }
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

// 在 SQL 和宿主投影设置相同的切换目录，之后使用正常的队列准入和写线程。
async function pinBatchDirectory(current: QueuedMessageTestRig) {
  const dir = await identifyThreadDirectory(current.root)
  // 队列初始化可能替换宿主投影，等它落库后再绑定最新记录。
  await current.store.drain()
  await withTestAgentSessionDatabase(current.root, (db) =>
    db
      .prepare(
        "UPDATE agent_session_records SET record_json=json_set(record_json,'$.threadDirectory',json(?)) WHERE session_id=?"
      )
      .run(JSON.stringify(dir), SESSION)
  )
  const record = current.store.getRecord(SESSION)!
  record.threadDirectory = dir
  return record
}

it('holds drifted cards even with agent picks off until an explicit retry', async () => {
  let path = ''
  const finish = await seedQueue(['keep one', 'keep two'].map(hostTestMessage), undefined, {
    hostDeps: { isProviderSwitchReleased: () => false, resolveWorkspacePath: async () => path }
  })
  const current = rig!
  const batch = await snapshot()
  await pinBatchDirectory(current)
  expect(await sendAll(batch)).toMatchObject({
    ok: false,
    refusal: { code: 'execution_owner_reconciling' }
  })
  const held = () => journal().queuedMessages.list()
  expect((await held()).map((card) => card.holdReason)).toEqual([
    QUEUED_MESSAGE_PAUSED_SEND_FAILED,
    QUEUED_MESSAGE_PAUSED_SEND_FAILED
  ])
  path = current.root
  await finish('success')
  await current.host.history({ sessionId: SESSION, direction: 'tail' })
  expect((await held()).map((card) => card.state)).toEqual(['waiting', 'waiting'])
  expect(await current.sendNow(batch.messageIds[0]!)).toMatchObject({ ok: true })
  expect((await held()).find((card) => card.messageId === batch.messageIds[1])?.holdReason).toBe(
    QUEUED_MESSAGE_PAUSED_SEND_FAILED
  )
})

it('rolls back a batch when the workspace is rebound after the writer reaches its SQL lock', async () => {
  const lock = new Int32Array(new SharedArrayBuffer(4))
  setEnvironmentData('orca:writer-lock', lock)
  try {
    const finish = await seedQueue(['persist one', 'persist two'].map(hostTestMessage))
    await finish()
    const current = rig!
    const batch = await snapshot()
    const record = await pinBatchDirectory(current)
    const token = captureThreadAdmission(record)!
    const { db } = openJournalDomainDatabase(await initializeJournalDomainDatabase(current.root))
    try {
      const source = {
        store: current.store,
        sessions: current.host.collaboratorsForTests().sessions
      }
      const id = hostTestOperationId()
      const write = journal().appendQueueBatch(
        batch,
        id,
        current.store.getConversation(SESSION)!.currentFence,
        () => {
          const authority = captureHostStructuredAgentSessionWork(source, SESSION, journal())
          db.exec('BEGIN IMMEDIATE')
          Atomics.store(lock, 0, 1)
          return authority
        },
        undefined,
        false,
        token
      )
      const rejected = expect(write).rejects.toThrow('thread_directory_changed')
      try {
        await expect.poll(() => Atomics.load(lock, 0)).toBe(2)
        invalidateThreadDirectory(record.location.workspaceId)
      } finally {
        db.exec('ROLLBACK')
      }
      await rejected
      expect((await journal().queuedMessages.list()).map((card) => card.state)).toEqual([
        'waiting',
        'waiting'
      ])
      expect(await current.submission(id)).toBeFalsy()
    } finally {
      db.close()
    }
  } finally {
    setEnvironmentData('orca:writer-lock', undefined)
  }
})
