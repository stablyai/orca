import { afterEach, expect, it } from 'vitest'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem
} from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import { typedOnAnotherDevice } from '../../../../bots/bot-typed-in-orca'
import type { AgentSessionQueueBatch } from '../../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestMessage,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { leaveUnfinishedWork } from './structured-agent-session-leftover-settlement.test-fixture'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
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
  rigOptions?: Parameters<typeof createQueuedMessageTestRig>[0]
) {
  const current = (rig = await createQueuedMessageTestRig(rigOptions))
  const opening = await current.workingSend()
  await current.settleAccepted(opening, 'opening')
  const identity = {
    provider: 'codex' as const,
    threadId: THREAD,
    turnId: `turn-of-${opening}`,
    ordinal: 0
  }
  const turn = {
    kind: 'turn' as const,
    turnId: identity.turnId,
    userItemId: agentJournalSubmissionKey(opening),
    startedAt: HOST_TEST_NOW
  }
  const placement = { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  await journal().appendItem(identity, { ...turn, state: 'running' }, placement)
  for (const [index, body] of bodies.entries()) {
    await journal().queuedMessages.insert({
      messageId: hostTestOperationId(),
      body,
      unattended: false,
      deliveryMode: 'queue',
      ...configure?.(index)
    })
  }
  return async () => {
    await journal().appendItem(
      identity,
      { ...turn, state: 'completed', completedAt: HOST_TEST_NOW + 1, outcome: 'failure' },
      placement
    )
    expect(await current.queuePause()).toEqual({ reason: 'failed' })
  }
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
  const method = 'agentSession.queuedMessagesSendAll'
  return rig!.host.queuedMessagesSendAll(QUEUED_RIG_CALLER, {
    envelope: {
      ...rig!.envelope({ batch }, method, clientMessageId),
      expectedRuntimeFence: rig!.store.getConversation(SESSION)!.currentFence
    },
    batch
  })
}

it('admits all 51 published cards once and preserves byte-for-byte text order', async () => {
  const texts = Array.from({ length: 51 }, (_, index) => `line ${index + 1}`)
  const finish = await seedQueue(texts.map(hostTestMessage))
  await finish()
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

it('returns every original card after a proven rejection and leaves them available for explicit retry', async () => {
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
  await finish()
  const batch = await snapshot()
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

it('keeps provider-ambiguous batches out of the queue and never dispatches the replay', async () => {
  const finish = await seedQueue(['one', 'two'].map(hostTestMessage))
  await finish()
  rig!.dispatch.mockResolvedValueOnce({ state: 'unknown', reason: 'fixture acknowledgement lost' })
  const batch = await snapshot()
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
