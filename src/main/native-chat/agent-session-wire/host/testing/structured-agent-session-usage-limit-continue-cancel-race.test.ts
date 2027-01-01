import { usageLimitContinueMutation } from '../../recovery/structured-agent-session-usage-limit-continue-message'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { afterEach, expect, it } from 'vitest'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import {
  NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE,
  usageLimitStopWithdrawal
} from '#shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import {
  agentSessionMessagePayload,
  agentSessionSendBodyFingerprint
} from '#shared/agent-session/requests/structured-agent-session-send-mutation'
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
async function dueChat(resetsAt: number | null = RESET) {
  rig = await createQueuedMessageTestRig({
    restartable: true,
    now: () => RESET + 20_000,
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
  await appendUsageLimitedTurn(journal, { fence, resetsAt })
  const cut = (await journal.reads.usageLimitCut())!
  if (resetsAt !== null) {
    // Past the reset and the sweep's grace after it.
    expect(await host.readUsageLimitContinue(SESSION)).toMatchObject({ state: 'scheduled' })
  }
  return {
    host,
    store,
    journal,
    fence,
    cut,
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
    whileAdmitting: (origin: 'client' | 'host', during: (clientMessageId: string) => void) => {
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
          during(operation.input.clientMessageId)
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

it('sends nothing when Stop recorded reset 0 before the reset time filled in', async () => {
  const { host, store, journal, fence, cut, continuations } = await dueChat(null)
  const withdrawal = usageLimitStopWithdrawal(cut)
  expect(withdrawal).toEqual({ turnItemId: cut.turnItemId, resetsAt: 0 })
  await store.cancelUsageLimitContinue(SESSION, withdrawal!)
  const fact = agentSessionFailureFact('usageLimitReached', { usageLimit: { resetsAt: RESET } })
  await journal.appendItem(
    { provider: 'orca', clientMessageId: 'usage-limited-limit' },
    { kind: 'status', ...agentSessionFailureWords(fact, { surface: 'row' }) },
    { fence, turnScope: { kind: 'turn', turnItemId: cut.turnItemId } }
  )
  expect(await host.readUsageLimitContinue(SESSION)).toMatchObject({ state: 'cancelled' })
  expect(await host.usageLimitContinue.disposition(SESSION, cut.turnItemId)).toBe('ended')
  await host.usageLimitContinue.tick()
  expect(await continuations()).toEqual([])
})

it('cancels through usageLimitContinue.cancel with reset 0 before the reset time fills in', async () => {
  const { host, journal, fence, cut, continuations } = await dueChat(null)
  await host.usageLimitContinue.cancel({
    sessionId: SESSION,
    turnItemId: cut.turnItemId,
    resetsAt: 0
  })
  const fact = agentSessionFailureFact('usageLimitReached', { usageLimit: { resetsAt: RESET } })
  await journal.appendItem(
    { provider: 'orca', clientMessageId: 'usage-limited-limit' },
    { kind: 'status', ...agentSessionFailureWords(fact, { surface: 'row' }) },
    { fence, turnScope: { kind: 'turn', turnItemId: cut.turnItemId } }
  )
  expect(await host.readUsageLimitContinue(SESSION)).toMatchObject({ state: 'cancelled' })
  expect(await host.usageLimitContinue.disposition(SESSION, cut.turnItemId)).toBe('ended')
  await host.usageLimitContinue.tick()
  expect(await continuations()).toEqual([])
})

it.each([
  ['hostRestarted', 'refused'],
  ['hostRestarted', 'limited'],
  ['hostRestarted', 'signed out'],
  ['hostRestarted', 'long'],
  ['hostRestarted', 'short'],
  ['hostRestarted', 'report first'],
  ['hostRestarted', 'report last'],
  ['providerStartFailed', 'refused'],
  ['providerStartFailed', 'replacement exit'],
  ['restartFailed', 'refused'],
  ['hostStopped', 'refused'],
  ['hostFault', 'refused'],
  ['notSignedIn', 'closed'],
  ['cancelled', 'closed'],
  ['restartFailed', 'newer message']
] as const)('allows one reset retry only before handover: %s, %s', async (first, scenario) => {
  const { host, journal, cut, fence, whileAdmitting } = await dueChat()
  let sent = ''
  const report = () =>
    journal.appendLifecycleBatch({
      settlementId: 'report',
      fence,
      mutations: [
        {
          kind: 'item',
          itemId: 'report',
          turnScope: { kind: 'thread' },
          body: {
            kind: 'turn',
            turnId: 'report',
            userItemId: 'report',
            originCallIds: ['command'],
            state: 'completed',
            outcome: 'success',
            startedAt: RESET,
            completedAt: RESET
          }
        },
        {
          kind: 'item',
          itemId: 'result',
          turnScope: { kind: 'turn', turnItemId: 'report' },
          body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Done' }] }
        }
      ]
    })
  if (scenario === 'report first') {
    await report()
  }
  const replaced = scenario === 'replacement exit'
  for (const retry of [false, true]) {
    const second = scenario === 'signed out' ? 'notSignedIn' : 'startFailed'
    const kind = retry && first === 'hostRestarted' ? second : first
    const { envelope, body } = await usageLimitContinueMutation({
      sessionId: SESSION,
      cut,
      stopsCommands: scenario === 'long',
      at: RESET,
      expectedRuntimeFence: fence
    })
    const clientMessageId = envelope.clientOperationId
    // Hold the chat lane while seeding a historical submission and its settlement so the live
    // delivery loop cannot wake on the transient pending row and race the test setup.
    const settled = await host.serialize(SESSION, async () => {
      // Watched while the lane is held: the host's own sweep can send the retry before the tick below.
      whileAdmitting('host', (id) => {
        sent = id
      })
      await journal.write({
        kind: 'submission',
        input: {
          clientMessageId,
          body,
          fence,
          origin: 'host',
          handoverRecorded: true,
          payloadFingerprint: agentSessionSendBodyFingerprint(SESSION, body)
        }
      })
      expect(await journal.reads.usageLimitSweepCut()).toBeNull()
      if (replaced) {
        await journal.resolveDispatch({
          clientMessageId,
          state: 'pending',
          fence,
          turnScope: { kind: 'thread' }
        })
      }
      if (retry && scenario === 'limited') {
        await rig!.settleAccepted(clientMessageId, 'retry')
        await appendUsageLimitedTurn(journal, {
          fence,
          name: 'retry',
          resetsAt: RESET + 60000,
          userItemId: agentJournalSubmissionKey(clientMessageId)
        })
        expect(await journal.reads.usageLimitSweepCut()).toMatchObject({ chain: 1 })
        return true
      }
      await journal.write({
        kind: 'dispatch',
        input: {
          clientMessageId,
          fence,
          state: 'rejected',
          ...agentSessionFailureWords(
            agentSessionFailureFact(kind, replaced ? { neverReachedAgent: true } : {}),
            { surface: 'rejection' }
          )
        }
      })
      return false
    })
    if (settled) {
      return
    }
    if (scenario === 'report first' || scenario === 'report last') {
      if (scenario === 'report last') {
        await report()
      }
      expect(await journal.reads.usageLimitSweepCut()).toEqual({ ...cut, retryUnsent: true })
      await host.usageLimitContinue.tick()
      await eventually(() => expect(rig!.dispatch.mock.calls).toHaveLength(1))
      const [{ clientMessageId: delivered }] = rig!.dispatch.mock.calls[0]!
      expect(delivered).not.toBe(clientMessageId)
      await eventually(async () =>
        expect((await rig!.submission(delivered))?.handedOverAt).toBeDefined()
      )
      await host.usageLimitContinue.tick()
      expect(rig!.dispatch.mock.calls).toHaveLength(1)
      expect(await journal.reads.usageLimitSweepCut()).toBeNull()
      return
    }
    if (scenario === 'long' || scenario === 'short') {
      const reopened = await journal.reads.usageLimitSweepCut()
      expect(reopened?.retryStoppedCommands).toBe(scenario === 'long' ? true : undefined)
      await host.usageLimitContinue.tick()
      await eventually(async () => {
        const retry = await journal.reads.item(agentJournalSubmissionKey(sent))
        expect(retry?.body).toMatchObject({ blocks: body.blocks })
      })
      return
    }
    if (scenario === 'newer message') {
      await journal.appendItem(
        { provider: 'orca', clientMessageId: 'newer' },
        hostTestMessage('Do something else'),
        { fence, turnScope: { kind: 'thread' } }
      )
      await report()
    }
    if (retry || (scenario !== 'refused' && scenario !== 'limited' && scenario !== 'signed out')) {
      expect(await journal.reads.usageLimitCut()).toBeNull()
      if (kind === 'notSignedIn') {
        expect(await journal.reads.usageLimitSweepCut()).toMatchObject({ signedOut: { fence } })
      } else {
        expect(await journal.reads.usageLimitSweepCut()).toBeNull()
      }
      return
    }
    expect(await journal.reads.usageLimitSweepCut()).toEqual({ ...cut, retryUnsent: true })
  }
})
