import { afterEach, expect, it } from 'vitest'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE } from '../../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { agentSessionMessagePayload } from '../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { AgentSessionOptionRejectedError } from '../../options/structured-agent-session-option-error'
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

// R3, bounded: a usage-limit cut whose continue the pause refuses (its model is gone after the agent's
// sign-in changed) ends at once. No attempt is spent, nothing is scheduled again, and a cold restart
// from disk brings neither the cut nor a continue back.
const RESET = NOW + 60_000
let rig: QueuedMessageTestRig | undefined
afterEach(async () => rig?.dispose())

const PAUSE = () =>
  new AgentSessionOptionRejectedError(
    'Gemini 4 Neon is not available after the sign-in changed',
    'optionRejected',
    agentSessionFailureFact('selectionUnavailableAfterSignInChange', {
      selection: { which: 'model', model: 'Gemini 4 Neon' }
    })
  )

async function dueChat() {
  let clock = NOW
  rig = await createQueuedMessageTestRig({
    now: () => clock,
    restartable: true,
    usageLimitAutoContinue: {
      isEnabled: () => true,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {}
    }
  })
  const current = rig
  await eventually(() =>
    expect(current.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  await current.store.setSessionTabVisibility(SESSION, true)
  const { journal } = await current.host.conversation(SESSION)
  await appendUsageLimitedTurn(journal, {
    fence: current.store.getRecord(SESSION)!.lease.runtimeFence,
    resetsAt: RESET
  })
  const cut = (await journal.reads.usageLimitCut())!
  clock = RESET + 20_000
  expect(await current.host.readUsageLimitContinue(SESSION)).toMatchObject({ state: 'scheduled' })
  current.dispatch.mockRejectedValue(PAUSE())
  const reads = async () => (await current.host.conversation(SESSION)).journal.reads
  return {
    cut,
    reads,
    advance: (ms: number) => {
      clock += ms
    },
    clickContinue: () => {
      const body = hostTestMessage(NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE)
      const fields = {
        body: agentSessionMessagePayload(body),
        usageLimitContinuationOfTurnItemId: cut.turnItemId
      }
      return current.host.send(QUEUED_RIG_CALLER, {
        envelope: current.envelope(fields, 'agentSession.send', hostTestOperationId()),
        ...fields,
        body,
        userSend: true
      })
    }
  }
}

/** Every continue sent was refused by the pause itself, never by anything before it. */
async function allPaused(
  reads: () => Promise<{
    sendFingerprints(): Promise<{ clientMessageId: string }[]>
    submission(id: string): Promise<{ rejection?: { kind: string } } | undefined>
  }>
) {
  const sends = await (await reads()).sendFingerprints()
  expect(sends.length).toBeGreaterThan(0)
  for (const { clientMessageId } of sends) {
    expect((await (await reads()).submission(clientMessageId))?.rejection?.kind).toBe(
      'selectionUnavailableAfterSignInChange'
    )
  }
}

/** Settled: nothing pending, the cut gone, and no continue scheduled. */
async function ended(
  reads: () => Promise<{
    pendingSubmissions(): Promise<unknown[]>
    usageLimitCut(): Promise<unknown>
  }>
) {
  // The refusal's commit can land just after its send stops being pending: wait for both.
  await eventually(async () => {
    const current = await reads()
    expect(await current.pendingSubmissions()).toEqual([])
    expect(await current.usageLimitCut()).toBeNull()
  })
  expect(await rig!.host.readUsageLimitContinue(SESSION)).not.toMatchObject({ state: 'scheduled' })
}

it('ends the cut at once when its automatic continue is paused, and stays ended across a restart', async () => {
  const chat = await dueChat()
  await rig!.host.usageLimitContinue.tick()
  await eventually(() => expect(rig!.dispatch).toHaveBeenCalledTimes(1))
  await ended(chat.reads)
  await allPaused(chat.reads)
  chat.advance(10 * 60_000)
  await rig!.host.usageLimitContinue.tick()
  expect(rig!.dispatch).toHaveBeenCalledTimes(1)
  await rig!.crashRestartHostFromDisk()
  await ended(chat.reads)
  await rig!.host.usageLimitContinue.tick()
  expect(rig!.dispatch).toHaveBeenCalledTimes(1)
})

it('keeps a paused person’s Continue as a card, with one automatic try after it', async () => {
  const chat = await dueChat()
  await chat.clickContinue()
  await eventually(() => expect(rig!.dispatch).toHaveBeenCalledTimes(1))
  // The person's card is a returned card, so the cut reads again: the sweep tries once, is paused,
  // and that host continue (no card) ends the cut. The sweep runs only once the card is kept, so
  // it isn't left to the next scheduled pass.
  await eventually(async () => {
    const { journal } = await rig!.host.conversation(SESSION)
    expect(await journal.queuedMessages.list()).toEqual([
      expect.objectContaining({ state: 'returned' })
    ])
    expect(await (await chat.reads()).pendingSubmissions()).toEqual([])
  })
  await rig!.host.usageLimitContinue.tick()
  await eventually(() => expect(rig!.dispatch).toHaveBeenCalledTimes(2))
  await ended(chat.reads)
  expect(rig!.dispatch).toHaveBeenCalledTimes(2)
  await allPaused(chat.reads)
  await rig!.crashRestartHostFromDisk()
  await ended(chat.reads)
  await rig!.host.usageLimitContinue.tick()
  expect(rig!.dispatch).toHaveBeenCalledTimes(2)
})
