import { afterEach, expect, it, vi } from 'vitest'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { isStructuredAgentSessionStartFailureRow } from '#shared/agent-session/failures/structured-agent-session-start-failure-row-key'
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

const refusal = agentSessionFailureWords(agentSessionFailureFact('providerRejected'), {
  surface: 'rejection'
})

it.each([
  [
    'accepted',
    'Orca asked this agent to continue after a restart. Your own prompt was not re-sent.'
  ],
  [
    'rejected',
    "Orca couldn't continue this chat after the restart. Send a message to continue it."
  ],
  [
    'unknown',
    "Orca asked this agent to continue after the restart but couldn't confirm it did. Check its latest reply before sending another message."
  ]
] as const)('saves one %s note above everything the agent already did', async (state, note) => {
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
    return state === 'accepted'
      ? { state, providerIdentity: { ...identity, ordinal: 0 } }
      : state === 'rejected'
        ? { state, ...refusal }
        : { state, reason: 'the reply was lost' }
  })
  await current.host.restartResume.continueInterrupted(SESSION, cut.turnItemId)
  await eventually(async () => {
    const texts = await rowTexts(current)
    expect(texts.filter((text) => text.startsWith('Orca ') || text === 'first output')).toEqual([
      note,
      'first output'
    ])
  })
})

it('never claims the agent was asked when Orca died before handing the message over', async () => {
  const { current, cut } = await interruptedChat()
  const handingOver = Promise.withResolvers<void>()
  current.dispatch.mockImplementationOnce(() => {
    handingOver.resolve()
    return new Promise(() => {})
  })
  await current.host.restartResume.continueInterrupted(SESSION, cut.turnItemId)
  await handingOver.promise
  await current.crashRestartHostFromDisk()
  await current.host.conversation(SESSION)
  expect((await rowTexts(current)).filter((text) => text.startsWith('Orca '))).toEqual([])
})

it('keeps no callback for a continuation whose start failed', async () => {
  const { current, cut } = await interruptedChat()
  const set = vi.spyOn(Map.prototype, 'set')
  try {
    current.failNextStart(new Error('the agent could not start'))
    await current.host.restartResume.continueInterrupted(SESSION, cut.turnItemId)
    await eventually(async () => {
      const { items } = await readTestJournalSnapshot(current.journal())
      expect(items.some(({ itemId }) => isStructuredAgentSessionStartFailureRow(itemId))).toBe(true)
    })
    await eventually(() => {
      const kept = set.mock.calls.filter(([key, value], call) => {
        const map: unknown = set.mock.contexts[call]
        return (
          /^\d{13}-[0-9a-f]{32}$/.test(String(key)) &&
          typeof value === 'function' &&
          map instanceof Map &&
          map.get(key) === value
        )
      })
      expect(kept).toHaveLength(0)
    })
  } finally {
    set.mockRestore()
  }
})

it('keeps the SQL Orca-stop cut open after a failed Continue start and lets a retry succeed', async () => {
  const { current, cut } = await interruptedChat()
  current.failNextStart(new Error('the agent could not start'))
  const first = await current.host.restartResume.continueInterrupted(SESSION, cut.turnItemId)
  expect(first.outcome).toBe('pending')
  await eventually(async () => {
    const { items, submissions } = await readTestJournalSnapshot(current.journal())
    expect(items.some(({ itemId }) => isStructuredAgentSessionStartFailureRow(itemId))).toBe(true)
    expect(submissions.some((s) => s.origin === 'host' && s.dispatchState === 'rejected')).toBe(
      true
    )
  })
  // SQL cut skips the proven-unwritten refused restart continuation so Continue works again.
  expect(await current.journal().reads.orcaStopCut()).toEqual(cut)

  current.dispatch.mockResolvedValueOnce({
    state: 'accepted',
    providerIdentity: { provider: 'codex', threadId, turnId: 'next', ordinal: 0 }
  })
  const second = await current.host.restartResume.continueInterrupted(SESSION, cut.turnItemId)
  expect(second.outcome).toBe('pending')
  await eventually(async () => {
    const texts = await rowTexts(current)
    expect(texts).toContain(
      'Orca asked this agent to continue after a restart. Your own prompt was not re-sent.'
    )
  })
  expect(await current.journal().reads.orcaStopCut()).toBeNull()
})

it('closes the SQL Orca-stop cut on a newer user send or unknown-delivery continuation', async () => {
  const { current, cut } = await interruptedChat()
  current.failNextStart(new Error('the agent could not start'))
  await current.host.restartResume.continueInterrupted(SESSION, cut.turnItemId)
  await eventually(async () => {
    const { submissions } = await readTestJournalSnapshot(current.journal())
    expect(submissions.some((s) => s.origin === 'host' && s.dispatchState === 'rejected')).toBe(
      true
    )
  })
  expect(await current.journal().reads.orcaStopCut()).toEqual(cut)

  // A newer user send closes the cut.
  await current.workingSend()
  expect(await current.journal().reads.orcaStopCut()).toBeNull()
})

it('closes the SQL Orca-stop cut when a continuation settles unknown', async () => {
  const { current, cut } = await interruptedChat()
  current.dispatch.mockResolvedValueOnce({ state: 'unknown', reason: 'the reply was lost' })
  await current.host.restartResume.continueInterrupted(SESSION, cut.turnItemId)
  await eventually(async () => {
    const { submissions } = await readTestJournalSnapshot(current.journal())
    expect(submissions.some((s) => s.origin === 'host' && s.dispatchState === 'unknown')).toBe(true)
  })
  expect(await current.journal().reads.orcaStopCut()).toBeNull()
})
