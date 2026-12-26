import { afterEach, expect, it } from 'vitest'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import {
  NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE,
  usageLimitStopWithdrawal
} from '../../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { agentSessionMessagePayload } from '../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  HOST_TEST_NOW as NOW,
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
import { appendUsageLimitedTurn } from './structured-agent-session-usage-limited-turn.test-fixture'

const RESET = NOW + 60_000
let rig: QueuedMessageTestRig | undefined
afterEach(async () => rig?.dispose())

/** A visible chat stopped by a usage limit whose reset has passed, with auto-continue on. The card
 *  then offers Continue and "Don't auto-continue" together while the sweep is due too. */
async function dueChat() {
  let clock = NOW
  rig = await createQueuedMessageTestRig({
    now: () => clock,
    usageLimitAutoContinue: {
      isEnabled: () => true,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {}
    }
  })
  const current = rig
  const { host, store } = current
  await eventually(() =>
    expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  await store.setSessionTabVisibility(SESSION, true)
  const { journal } = await host.conversation(SESSION)
  await appendUsageLimitedTurn(journal, {
    fence: store.getRecord(SESSION)!.lease.runtimeFence,
    resetsAt: RESET
  })
  const cut = (await journal.reads.usageLimitCut())!
  // Past the reset and the sweep's grace after it.
  clock = RESET + 20_000
  expect(await host.readUsageLimitContinue(SESSION)).toMatchObject({ state: 'scheduled' })
  return {
    host,
    continuations: async () =>
      (await journal.reads.pendingSubmissions()).map(({ origin }) => origin),
    // As the card's Continue sends it: the continue message, naming the cut's turn.
    clickContinue: () => {
      const body = hostTestMessage(NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE)
      const fields = {
        body: agentSessionMessagePayload(body),
        usageLimitContinuationOfTurnItemId: cut.turnItemId
      }
      return host.send(QUEUED_RIG_CALLER, {
        envelope: current.envelope(fields, 'agentSession.send', hostTestOperationId()),
        ...fields,
        body,
        userSend: true
      })
    },
    clickCancel: () =>
      host.usageLimitContinue.cancel({
        sessionId: SESSION,
        turnItemId: cut.turnItemId,
        resetsAt: RESET
      }),
    /** Runs `during` once, as the journal begins admitting the first continuation from `origin`. */
    whileAdmitting: (origin: 'client' | 'host', during: () => void) => {
      const write = journal.write.bind(journal)
      let fired = false
      journal.write = async (operation, prepare) => {
        if (
          !fired &&
          operation.kind === 'send-admission' &&
          operation.continuationOfTurnItemId !== undefined &&
          operation.input.origin === origin
        ) {
          fired = true
          during()
        }
        return write(operation, prepare)
      }
      return () => fired
    }
  }
}

it('continues once when Continue and cancel land while the sweep continues the chat', async () => {
  const { host, continuations, clickContinue, clickCancel, whileAdmitting } = await dueChat()
  let clicks: Promise<unknown>[] = []
  const fired = whileAdmitting('host', () => {
    clicks = [clickContinue(), clickCancel()]
  })
  await host.usageLimitContinue.tick()
  expect(fired()).toBe(true)
  const [sent, cancelled] = await Promise.allSettled(clicks)
  // The sweep's continue was admitted first: the person's Continue is refused as superseded, not
  // sent a second time, and the cancel settles without error.
  expect(sent).toMatchObject({
    status: 'fulfilled',
    value: { ok: false, refusal: { details: { reason: 'continuationSuperseded' } } }
  })
  expect(cancelled).toMatchObject({ status: 'fulfilled' })
  expect(await continuations()).toEqual(['host'])
  await host.usageLimitContinue.tick()
  expect(await continuations()).toEqual(['host'])
})

it('still continues by the person when cancel lands first and the sweep races the Continue', async () => {
  const { host, continuations, clickContinue, clickCancel, whileAdmitting } = await dueChat()
  let sweep: Promise<void> = Promise.resolve()
  const fired = whileAdmitting('client', () => {
    sweep = host.usageLimitContinue.tick()
  })
  const [cancelled, sent] = await Promise.allSettled([clickCancel(), clickContinue()])
  await sweep
  expect(fired()).toBe(true)
  expect(cancelled).toMatchObject({ status: 'fulfilled' })
  // The cancel stops only the automatic continue, never the person's own.
  expect(sent).toMatchObject({ status: 'fulfilled', value: { ok: true } })
  expect(await continuations()).toEqual(['client'])
  await host.usageLimitContinue.tick()
  expect(await continuations()).toEqual(['client'])
})

it('sends nothing when Stop recorded reset 0 before the reset time filled in, or a new message arrived meanwhile', async () => {
  let clock = NOW
  rig = await createQueuedMessageTestRig({
    now: () => clock,
    usageLimitAutoContinue: {
      isEnabled: () => true,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {}
    }
  })
  const current = rig
  const { host, store } = current
  await eventually(() =>
    expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  await store.setSessionTabVisibility(SESSION, true)
  const { journal } = await host.conversation(SESSION)
  const fence = store.getRecord(SESSION)!.lease.runtimeFence
  const fillReset = (name: string, turnItemId: string) =>
    journal.appendItem(
      { provider: 'orca', clientMessageId: `${name}-limit` },
      {
        kind: 'status',
        ...agentSessionFailureWords(
          agentSessionFailureFact('usageLimitReached', { usageLimit: { resetsAt: RESET } }),
          { surface: 'row' }
        )
      },
      { fence, turnScope: { kind: 'turn', turnItemId } }
    )

  // 1. Stop with reset 0 before billing fills in RESET -> never sends.
  await appendUsageLimitedTurn(journal, { fence, resetsAt: null, name: 'stop-zero' })
  const firstCut = (await journal.reads.usageLimitCut())!
  const withdrawal = usageLimitStopWithdrawal(firstCut)
  expect(withdrawal).toEqual({ turnItemId: firstCut.turnItemId, resetsAt: 0 })
  await store.cancelUsageLimitContinue(SESSION, withdrawal!)
  await fillReset('stop-zero', firstCut.turnItemId)
  clock = RESET + 20_000
  expect(await host.readUsageLimitContinue(SESSION)).toMatchObject({ state: 'cancelled' })
  expect(await host.usageLimitContinue.disposition(SESSION, firstCut.turnItemId)).toBe('ended')
  await host.usageLimitContinue.tick()
  expect(await journal.reads.pendingSubmissions()).toEqual([])

  // 2. A newer user message arrives before late billing fills in RESET -> no automatic send.
  clock = NOW
  await appendUsageLimitedTurn(journal, { fence, resetsAt: null, name: 'new-msg' })
  const secondCut = (await journal.reads.usageLimitCut())!
  const body = hostTestMessage('follow up during billing')
  const fields = { body: agentSessionMessagePayload(body) }
  await host.send(QUEUED_RIG_CALLER, {
    envelope: current.envelope(fields, 'agentSession.send', hostTestOperationId()),
    ...fields,
    body,
    userSend: true
  })
  await fillReset('new-msg', secondCut.turnItemId)
  clock = RESET + 20_000
  await host.usageLimitContinue.tick()
  const origins = (await journal.reads.pendingSubmissions()).map(({ origin }) => origin)
  expect(origins).toEqual(['client'])
})
