import { afterEach, expect, it, vi } from 'vitest'
import { agentJournalSubmissionKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  eventually,
  type RigSendOptions
} from './structured-agent-session-queued-message-rig-provider.test-fixture'

// Which model a waiting message runs on once the chat's saved model changed while it waited.

const OLD = { model: 'old-model', effort: 'high' }
const CONNECTOR: RigSendOptions = { internal: true, personsMessage: true, origin: 'connector' }

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  await rig?.dispose()
  rig = undefined
})

async function chat(
  options: Parameters<typeof createQueuedMessageTestRig>[0] = { agent: 'claude' }
): Promise<QueuedMessageTestRig> {
  rig = await createQueuedMessageTestRig({ restartable: true, ...options })
  await pick(rig, OLD)
  return rig
}

const fenceOf = (current: QueuedMessageTestRig) =>
  current.store.getConversation(SESSION)!.currentFence

/** What the composer's model picker saves on the chat. */
const pick = (current: QueuedMessageTestRig, options: Record<string, string>) =>
  current.store.replaceSessionOptions({
    sessionId: SESSION,
    fence: fenceOf(current),
    options,
    now: NOW
  })

async function waiting(
  current: QueuedMessageTestRig,
  text: string,
  options?: RigSendOptions
): Promise<string> {
  const sent = await current.send(text, 'queue-if-active', options).result
  if (!sent.ok || !('queued' in sent.value)) {
    throw new Error(`expected ${text} to wait, got ${JSON.stringify(sent)}`)
  }
  return sent.value.queued.messageId
}

/** The provider's turn for the send `id`, running until it has an outcome. */
const turnOf = (current: QueuedMessageTestRig, id: string, outcome?: 'success' | 'failure') =>
  current.journal().appendItem(
    { provider: 'codex', threadId: THREAD, turnId: `turn-of-${id}`, ordinal: 0 },
    {
      kind: 'turn',
      turnId: `turn-of-${id}`,
      startedAt: NOW,
      userItemId: agentJournalSubmissionKey(id),
      ...(outcome ? { state: 'completed', outcome, completedAt: NOW } : { state: 'running' })
    },
    { fence: fenceOf(current), turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )

/** The running turn fails, so the queue pauses and everything waiting stays. */
async function failTurn(current: QueuedMessageTestRig, id: string): Promise<void> {
  await turnOf(current, id, 'failure')
  await current.settleAccepted(id, 'failed')
}

const choicesOf = (current: QueuedMessageTestRig, text: string) => {
  const call = current.dispatch.mock.calls.find(([input]) => JSON.stringify(input).includes(text))
  const { model, effort } = call?.[0].executionOptions ?? {}
  return call && { model, effort }
}

it('runs on a pick saved between the host looking at the chat and the message being claimed', async () => {
  const current = await chat()
  const failed = await current.workingSend()
  await waiting(current, 'WAITED', CONNECTOR)
  await failTurn(current, failed)
  const journal = current.journal()
  const claim = journal.claimAutomaticSubmission.bind(journal)
  let picks = 0
  let claimedAfter: Record<string, string> | undefined
  vi.spyOn(journal, 'claimAutomaticSubmission').mockImplementation(
    async (input, capture, ...rest) => {
      const picked = { model: `picked-${++picks}`, effort: 'low' }
      const captureThenPick = async () => {
        const captured = await capture()
        await pick(current, picked)
        return captured
      }
      const result = await claim(input, captureThenPick, ...rest)
      claimedAfter = result.kind === 'claimed' ? picked : claimedAfter
      return result
    }
  )
  await current.resume()
  await eventually(() => expect(choicesOf(current, 'WAITED')).toBeDefined())
  expect(claimedAfter).toBeDefined()
  expect(choicesOf(current, 'WAITED')).toEqual(claimedAfter)
})
