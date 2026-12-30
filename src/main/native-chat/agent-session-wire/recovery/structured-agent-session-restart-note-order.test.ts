import { afterEach, expect, it } from 'vitest'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { readTestJournalSnapshot } from '../../agent-session-journal/chat-reads/journal-observation.test-support'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as threadId
} from '../host/testing/structured-agent-session-host-test-data.test-fixture'
import { createStructuredAgentSessionLogger } from '../host/structured-agent-session-logger'
import { recordStructuredAgentSessionShutdownCut } from '../termination/structured-agent-session-orca-stop-row'
import { eventually } from '../host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../host/testing/structured-agent-session-queued-message-rig.test-fixture'

let rig: QueuedMessageTestRig | undefined
afterEach(() => rig?.dispose())

const rowTexts = async (current: QueuedMessageTestRig) =>
  (await readTestJournalSnapshot(current.journal())).items.flatMap(({ body }) =>
    body.kind === 'status'
      ? [body.text]
      : body.kind === 'message' && body.role === 'assistant'
        ? body.blocks.map((block) => (block.type === 'text' ? block.text : block.type))
        : []
  )

async function interruptedChat() {
  rig = await createQueuedMessageTestRig({ restartable: true })
  const sent = await rig.workingSend()
  const turn = { provider: 'codex' as const, threadId, turnId: 'cut', ordinal: 0 }
  rig.providerEvents().appendItem(
    turn,
    {
      kind: 'turn',
      turnId: 'cut',
      userItemId: agentJournalSubmissionKey(sent),
      state: 'interrupted',
      startedAt: HOST_TEST_NOW,
      completedAt: HOST_TEST_NOW
    },
    { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await rig.settleAccepted(sent, 'cut')
  await rig.store.setSessionTabVisibility(SESSION, true)
  const { runtimeFence: fence } = rig.store.requireWritableRecord(SESSION).lease
  await recordStructuredAgentSessionShutdownCut({
    journal: rig.journal(),
    sessionId: SESSION,
    fence,
    rowFence: fence,
    generation: 'quit',
    turnItemId: agentJournalItemKey(turn),
    trigger: 'quit',
    logger: createStructuredAgentSessionLogger()
  })
  await rig.crashRestartHostFromDisk()
  await rig.host.conversation(SESSION)
  const cut = await rig.journal().reads.orcaStopCut()
  if (!cut) {
    throw new Error('the chat was not cut')
  }
  return { current: rig, cut }
}

it('saves that Orca asked before anything the agent does, however fast it answers', async () => {
  const { current, cut } = await interruptedChat()
  current.dispatch.mockImplementationOnce(async () => {
    const identity = { provider: 'codex' as const, threadId, turnId: 'next', ordinal: 1 }
    await current.journal().appendItem(
      identity,
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'first output' }] },
      {
        fence: current.store.requireWritableRecord(SESSION).lease.runtimeFence,
        turnScope: AGENT_JOURNAL_THREAD_SCOPE
      }
    )
    return { state: 'accepted', providerIdentity: { ...identity, ordinal: 0 } }
  })
  await current.host.restartResume.continueInterrupted(SESSION, cut.turnItemId)
  await eventually(async () => {
    expect((await rowTexts(current)).slice(-2)).toEqual([
      'Orca asked this agent to continue after a restart. Your own prompt was not re-sent.',
      'first output'
    ])
  })
})

it('rewrites that row when the agent then refuses, so the chat never says both', async () => {
  const { current, cut } = await interruptedChat()
  current.dispatch.mockResolvedValueOnce({
    state: 'rejected',
    ...agentSessionFailureWords(agentSessionFailureFact('providerRejected'), {
      surface: 'rejection'
    })
  })
  await current.host.restartResume.continueInterrupted(SESSION, cut.turnItemId)
  await eventually(async () => {
    expect((await rowTexts(current)).filter((text) => text.startsWith('Orca '))).toEqual([
      "Orca couldn't continue this chat after the restart. Send a message to continue it."
    ])
  })
})
