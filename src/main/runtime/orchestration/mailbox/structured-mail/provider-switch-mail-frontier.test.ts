import { afterEach, expect, it } from 'vitest'
import type { AgentMessageSource } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import { BotGroupStore } from '../../../../bots/bot-group-store'
import { CODEX_STRUCTURED_AGENT } from '../../../../codex/structured/launch/codex-structured-agent-definition'
import { PI_RPC_AGENT } from '../../../../pi/rpc-agent-definition'
import { structuredSendAnswer } from '../../../../native-chat/agent-session-wire/delivery/structured-agent-session-queued-send-answer'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestOperationId
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { structuredAgentsDeclaringNothing } from '../../../../native-chat/agent-session-wire/providers/testing/structured-agent-session-adapter-router.test-fixture'
import { OrchestrationDb } from '../../db/orchestration-db'
import { settleStructuredMailAttempt } from './structured-mail-custody'
import {
  readProviderSwitchConsentFrontier,
  readProviderSwitchOperationPosition
} from './provider-switch-mail-frontier'

const MAILBOX = 'run:run-frontier-1'

const piHostBase = {
  agents: structuredAgentsDeclaringNothing([CODEX_STRUCTURED_AGENT, PI_RPC_AGENT]),
  resolveProviderSwitchAccount: async () => ({
    variable: 'PI_CODING_AGENT_DIR' as const,
    path: '/test/pi'
  })
}

function mailSource(messageIds: readonly string[], mailbox = MAILBOX): AgentMessageSource {
  return {
    kind: 'agent',
    senders: [
      { name: 'Worker', party: { address: 'worker:w1', terminalHandle: null, orcaSessionId: null } }
    ],
    orchestration: {
      message: 'mail-notice',
      mailbox,
      dispatchId: null,
      messages: messageIds.map((messageId) => ({
        messageId,
        runId: 'run-frontier-1',
        from: 'worker:w1'
      }))
    }
  }
}

let rig: QueuedMessageTestRig | undefined
let db: OrchestrationDb | undefined

afterEach(async () => {
  await rig?.dispose()
  rig = undefined
  db?.close()
  db = undefined
})

it('fences undrained pre-consent mail across pending switch, settled switch, mixed batches, parked queue and renewal on non-bot sessions', async () => {
  db = new OrchestrationDb(':memory:')
  const chat = await createQueuedMessageTestRig({
    restartable: true,
    hostDeps: {
      ...piHostBase,
      readConsentAdmissionFrontier: (sessionId) =>
        readProviderSwitchConsentFrontier(db!, sessionId),
      readOperationAdmissionPosition: (input) => readProviderSwitchOperationPosition(db!, input)
    }
  })
  rig = chat

  const prePending = db.insertMessage({
    from: 'worker:w1',
    to: MAILBOX,
    subject: 'Pre-consent 1',
    body: 'Accepted before consent, drained while pending'
  })
  const preSettled = db.insertMessage({
    from: 'worker:w1',
    to: MAILBOX,
    subject: 'Pre-consent 2',
    body: 'Accepted before consent, parked until settled'
  })
  const preMixed = db.insertMessage({
    from: 'worker:w1',
    to: MAILBOX,
    subject: 'Pre-consent 3',
    body: 'Accepted before consent, batched with post-consent mail'
  })

  expect(
    await chat.host.selectProvider({
      sessionId: SESSION,
      agent: 'pi',
      consent: { from: 'codex', fromPermission: 'ask', permission: 'full-access' }
    })
  ).toEqual({ status: 'selected' })
  expect(chat.store.getRecord(SESSION)?.selectedProvider?.consent?.queueThrough?.mailSequence).toBe(
    preMixed.sequence
  )

  const postMail = db.insertMessage({
    from: 'worker:w1',
    to: MAILBOX,
    subject: 'Post-consent',
    body: 'Accepted after consent'
  })

  // Pending switch: accepted-but-undrained pre-consent mail stays on codex.
  chat.dispatch.mockResolvedValueOnce({
    state: 'accepted',
    providerIdentity: { provider: 'codex', threadId: THREAD, turnId: 'turn-pre-1', ordinal: 1 }
  })
  const drainedPre = chat.send(prePending.body, undefined, {
    internal: true,
    from: mailSource([prePending.id])
  })
  await drainedPre.result
  await eventually(async () => {
    expect((await chat.submission(drainedPre.id))?.dispatchState).toBe('accepted')
  })
  expect(chat.store.getRecord(SESSION)?.provider).toBe('codex')
  expect(chat.store.getRecord(SESSION)?.selectedProvider?.agent).toBe('pi')

  // Pending switch: mixed batch containing pre-consent + post-consent mail stays on codex.
  chat.dispatch.mockResolvedValueOnce({
    state: 'accepted',
    providerIdentity: { provider: 'codex', threadId: THREAD, turnId: 'turn-mixed-1', ordinal: 2 }
  })
  const mixedPending = chat.send('Mixed batch', undefined, {
    internal: true,
    from: mailSource([preMixed.id, postMail.id]),
    fence: chat.store.getRecord(SESSION)!.lease.runtimeFence
  })
  await mixedPending.result
  await eventually(async () => {
    expect((await chat.submission(mixedPending.id))?.dispatchState).toBe('accepted')
  })
  expect(chat.store.getRecord(SESSION)?.provider).toBe('codex')

  // Post-consent mail triggers and settles the broadening switch to pi.
  chat.dispatch.mockResolvedValueOnce({
    state: 'accepted',
    providerIdentity: { provider: 'legacy', agent: 'pi', sessionId: THREAD, recordId: 'pi-1' }
  })
  const drainedPost = chat.send(postMail.body, undefined, {
    internal: true,
    from: mailSource([postMail.id]),
    fence: chat.store.getRecord(SESSION)!.lease.runtimeFence
  })
  await drainedPost.result
  await eventually(async () => {
    expect((await chat.submission(drainedPost.id))?.dispatchState).toBe('accepted')
    expect(chat.store.getRecord(SESSION)?.provider).toBe('pi')
    expect(chat.store.getRecord(SESSION)?.providerSwitch).toBeUndefined()
  })
  expect(chat.store.getRecord(SESSION)?.providerSwitchQueueBoundary?.mailSequence).toBe(
    preMixed.sequence
  )

  // Settled switch: parked pre-consent mail draining now is visibly refused, not dispatched to pi.
  const settledFence = chat.store.getRecord(SESSION)!.lease.runtimeFence
  const settledPre = chat.send(preSettled.body, undefined, {
    internal: true,
    from: mailSource([preSettled.id]),
    fence: settledFence
  })
  expect(
    db.reserveStructuredMailSend({
      mailbox_handle: MAILBOX,
      message_id: preSettled.id,
      session_id: SESSION,
      operation_id: settledPre.id,
      minted_at_ms: Date.now()
    })
  ).toBe(true)
  await settledPre.result
  await eventually(async () => {
    expect((await chat.submission(settledPre.id))?.rejection).toMatchObject({
      kind: 'providerSwitchQueuedPermission'
    })
  })
  expect(chat.dispatch).toHaveBeenCalledTimes(3)

  // A subsequent post-consent turn succeeds on pi; custody must NOT auto-redrive the refused mail.
  chat.dispatch.mockResolvedValueOnce({
    state: 'accepted',
    providerIdentity: { provider: 'legacy', agent: 'pi', sessionId: THREAD, recordId: 'pi-2' }
  })
  const postAfter = chat.send('Post-consent follow-up', undefined, { fence: settledFence })
  await postAfter.result
  await eventually(async () => {
    expect((await chat.submission(postAfter.id))?.dispatchState).toBe('accepted')
  })

  const journal = (await chat.host.conversation(SESSION)).journal
  const attempt = db.getStructuredMailSend(MAILBOX, preSettled.id)!
  const answer = await structuredSendAnswer(
    journal,
    () => ({ verdict: 'absent' }),
    SESSION,
    attempt.operation_id
  )
  expect(answer).toEqual({ kind: 'rejected', cancelled: false, recovered: false })
  const observation = await chat.host.mailObservation(attempt)
  expect(observation.state).toEqual({ kind: 'rejected', cancelled: false, recovered: false })
  const settledDecision = settleStructuredMailAttempt(db, attempt, observation, () => 'owed')
  expect(settledDecision.resend).toBe(false)
  expect(settledDecision.outstanding).toBe(true)

  // Even if a renewed operation_id is minted for the original pre-consent mail (with or without
  // body.from, via structured_mail_sends), native execution still refuses it on pi.
  const renewedWithFrom = chat.send(preSettled.body, undefined, {
    internal: true,
    from: mailSource([preSettled.id]),
    fence: settledFence
  })
  await renewedWithFrom.result
  await eventually(async () => {
    expect((await chat.submission(renewedWithFrom.id))?.rejection).toMatchObject({
      kind: 'providerSwitchQueuedPermission'
    })
  })
  const renewedByMap = chat.send(preSettled.body, undefined, {
    internal: true,
    fence: settledFence
  })
  expect(
    db.reserveStructuredMailSend(
      {
        mailbox_handle: MAILBOX,
        message_id: preSettled.id,
        session_id: SESSION,
        operation_id: renewedByMap.id,
        minted_at_ms: Date.now()
      },
      attempt.operation_id
    )
  ).toBe(true)
  await renewedByMap.result
  await eventually(async () => {
    expect((await chat.submission(renewedByMap.id))?.rejection).toMatchObject({
      kind: 'providerSwitchQueuedPermission'
    })
  })

  // Settled switch: mixed batch containing pre-consent + post-consent mail is also refused on pi.
  const mixedSettled = chat.send('Mixed batch on pi', undefined, {
    internal: true,
    from: mailSource([preMixed.id, postMail.id]),
    fence: settledFence
  })
  await mixedSettled.result
  await eventually(async () => {
    expect((await chat.submission(mixedSettled.id))?.rejection).toMatchObject({
      kind: 'providerSwitchQueuedPermission'
    })
  })

  // Queued/parked card for pre-consent mail returns visibly rather than executing on pi.
  const queuedPre = chat.send(preSettled.body, 'queue-if-active', {
    internal: true,
    from: mailSource([preSettled.id]),
    fence: settledFence
  })
  await queuedPre.result
  await eventually(async () => {
    expect((await chat.submission(queuedPre.id))?.rejection).toMatchObject({
      kind: 'providerSwitchQueuedPermission'
    })
  })
  expect(chat.dispatch).toHaveBeenCalledTimes(4)
})

it('preserves durable mail and local group frontiers across host restart without in-memory pre-consent sets', async () => {
  db = new OrchestrationDb(':memory:')
  const groupStore = new BotGroupStore(db.db)
  const groupSessionId = 'bot-group-member-group-1-bot-1'
  const chat = await createQueuedMessageTestRig({
    sessionId: groupSessionId,
    restartable: true,
    hostDeps: {
      ...piHostBase,
      readConsentAdmissionFrontier: (sessionId) =>
        readProviderSwitchConsentFrontier(db!, sessionId),
      readOperationAdmissionPosition: (input) => readProviderSwitchOperationPosition(db!, input)
    }
  })
  rig = chat

  const preMail = db.insertMessage({
    from: 'worker:w1',
    to: MAILBOX,
    subject: 'Pre-consent mail before restart',
    body: 'Unread mail before consent'
  })
  const preGroupOp = hostTestOperationId()
  const prePost = groupStore.append(
    {
      id: 'group-msg-pre',
      groupId: 'group-1',
      author: { kind: 'owner' },
      text: 'Pre-consent room post',
      createdAt: 1_000,
      turns: [
        {
          botId: 'bot-1',
          botName: 'Builder',
          avatar: 'bot-1',
          agent: 'codex',
          sessionId: groupSessionId,
          operationId: preGroupOp
        }
      ]
    },
    new Map([[preGroupOp, 'pending-context']])
  )

  expect(
    await chat.host.selectProvider({
      sessionId: groupSessionId,
      agent: 'pi',
      consent: { from: 'codex', fromPermission: 'ask', permission: 'full-access' }
    })
  ).toEqual({ status: 'selected' })
  expect(
    chat.store.getRecord(groupSessionId)?.selectedProvider?.consent?.queueThrough
  ).toMatchObject({
    mailSequence: preMail.sequence,
    groupMessageSequence: prePost.sequence
  })

  chat.dispatch.mockResolvedValueOnce({
    state: 'accepted',
    providerIdentity: { provider: 'legacy', agent: 'pi', sessionId: THREAD, recordId: 'pi-open' }
  })
  const postTurn = chat.send('Post-consent turn')
  await postTurn.result
  await eventually(async () => {
    expect((await chat.submission(postTurn.id))?.dispatchState).toBe('accepted')
    expect(chat.store.getRecord(groupSessionId)?.provider).toBe('pi')
    expect(chat.store.getRecord(groupSessionId)?.providerSwitch).toBeUndefined()
  })

  // Crash-restart from disk: reloads AgentSessionRecordStore and drops all process-local state.
  await chat.crashRestartHostFromDisk()
  expect(chat.store.getRecord(groupSessionId)?.providerSwitchQueueBoundary).toMatchObject({
    mailSequence: preMail.sequence,
    groupMessageSequence: prePost.sequence
  })

  const restartedFence = chat.store.getRecord(groupSessionId)!.lease.runtimeFence
  // Retargeting a pre-consent group turn keeps its original bot_group_messages.sequence.
  const retargetedOp = hostTestOperationId()
  groupStore.retarget(prePost.id, retargetedOp)
  const resumedGroup = chat.send('Pre-consent room post', undefined, {
    internal: true,
    fence: restartedFence
  })
  // Link resumedGroup.id to the same pre-consent room post as a resumed pending delivery would.
  groupStore.retarget(prePost.id, resumedGroup.id)
  await resumedGroup.result
  await eventually(async () => {
    expect((await chat.submission(resumedGroup.id))?.rejection).toMatchObject({
      kind: 'providerSwitchQueuedPermission'
    })
  })

  // Pre-consent unread mail draining after restart is also refused on pi.
  const drainedAfterRestart = chat.send(preMail.body, undefined, {
    internal: true,
    from: mailSource([preMail.id]),
    fence: restartedFence
  })
  await drainedAfterRestart.result
  await eventually(async () => {
    expect((await chat.submission(drainedAfterRestart.id))?.rejection).toMatchObject({
      kind: 'providerSwitchQueuedPermission'
    })
  })

  // Post-consent room post after restart runs normally on pi.
  chat.dispatch.mockResolvedValueOnce({
    state: 'accepted',
    providerIdentity: { provider: 'legacy', agent: 'pi', sessionId: THREAD, recordId: 'pi-after' }
  })
  const postGroupSend = chat.send('Post-consent room post', undefined, {
    internal: true,
    fence: restartedFence
  })
  groupStore.append(
    {
      id: 'group-msg-post',
      groupId: 'group-1',
      author: { kind: 'owner' },
      text: 'Post-consent room post',
      createdAt: 2_000,
      turns: [
        {
          botId: 'bot-1',
          botName: 'Builder',
          avatar: 'bot-1',
          agent: 'pi',
          sessionId: groupSessionId,
          operationId: postGroupSend.id
        }
      ]
    },
    new Map([[postGroupSend.id, 'post-context']])
  )
  await postGroupSend.result
  await eventually(async () => {
    expect((await chat.submission(postGroupSend.id))?.dispatchState).toBe('accepted')
  })
  expect(chat.dispatch).toHaveBeenCalledTimes(2)
})

it('returns a queued pre-consent mail card visibly when parked behind active work on a settled switch', async () => {
  db = new OrchestrationDb(':memory:')
  const chat = await createQueuedMessageTestRig({
    restartable: true,
    hostDeps: {
      ...piHostBase,
      readConsentAdmissionFrontier: (sessionId) =>
        readProviderSwitchConsentFrontier(db!, sessionId),
      readOperationAdmissionPosition: (input) => readProviderSwitchOperationPosition(db!, input)
    }
  })
  rig = chat

  const preParked = db.insertMessage({
    from: 'worker:w1',
    to: MAILBOX,
    subject: 'Pre-consent parked',
    body: 'Accepted before consent, queued behind active pi turn'
  })
  expect(
    await chat.host.selectProvider({
      sessionId: SESSION,
      agent: 'pi',
      consent: { from: 'codex', fromPermission: 'ask', permission: 'full-access' }
    })
  ).toEqual({ status: 'selected' })

  // Start and hold an active post-consent turn on pi so subsequent mail queues as a card.
  let finishActiveTurn!: () => void
  const holdTurn = new Promise<void>((resolve) => {
    finishActiveTurn = resolve
  })
  chat.dispatch.mockImplementationOnce(async () => {
    await holdTurn
    return {
      state: 'accepted',
      providerIdentity: {
        provider: 'legacy',
        agent: 'pi',
        sessionId: THREAD,
        recordId: 'pi-active'
      }
    }
  })
  const active = chat.send('Active post-consent turn')
  await eventually(() => expect(chat.store.getRecord(SESSION)?.provider).toBe('pi'))
  const piFence = chat.store.getRecord(SESSION)!.lease.runtimeFence

  // Pre-consent mail enters the queue as a card while pi is busy.
  try {
    const queued = chat.send(preParked.body, 'queue-if-active', {
      internal: true,
      from: mailSource([preParked.id]),
      fence: piFence
    })
    await queued.result
    const journal = (await chat.host.conversation(SESSION)).journal
    expect(await journal.queuedMessages.get(queued.id)).toMatchObject({ state: 'waiting' })

    // When the active pi turn completes and the card drains, the card returns visibly (never runs on pi).
    finishActiveTurn()
    await active.result
    await eventually(async () => {
      expect(await journal.queuedMessages.get(queued.id)).toMatchObject({
        state: 'returned',
        returnedRejection: { kind: 'providerSwitchQueuedPermission' }
      })
    })
  } finally {
    finishActiveTurn?.()
  }
  expect(chat.dispatch).toHaveBeenCalledTimes(1)
})
