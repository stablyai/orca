import { afterEach, expect, it, vi } from 'vitest'
import { agentJournalSubmissionKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  hostTestOperationId,
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  eventually,
  type RigSendOptions
} from './structured-agent-session-queued-message-rig-provider.test-fixture'

// Which model a waiting message runs on once the chat's saved model changed while it waited.

const OLD = { model: 'old-model', effort: 'high' }
const NEW = { model: 'new-model', effort: 'low' }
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
const runsOn = (current: QueuedMessageTestRig, text: string, choices: Record<string, unknown>) =>
  eventually(() => expect(choicesOf(current, text)).toEqual(choices))

it.each([
  ['a chat app’s message', CONNECTOR, NEW],
  ['a message typed in Orca', undefined, OLD],
  ['an automation run', { internal: true, origin: 'automation-run' } as const, OLD],
  [
    'a worker’s report',
    { internal: true, from: { kind: 'agent', senders: [], orchestration: null } } as const,
    OLD
  ]
])('%s that waited runs on the right model after a pick', async (_who, options, choices) => {
  const current = await chat()
  const failed = await current.workingSend()
  await waiting(current, 'WAITED', options)
  await failTurn(current, failed)
  await pick(current, NEW)
  await current.resume()
  await runsOn(current, 'WAITED', choices)
})

it('sends a waiting chat app message now on the model the chat has', async () => {
  const current = await chat()
  const failed = await current.workingSend()
  const card = await waiting(current, 'WAITED', CONNECTOR)
  await failTurn(current, failed)
  await pick(current, NEW)
  expect(await current.sendNow(card)).toMatchObject({ ok: true })
  await runsOn(current, 'WAITED', NEW)
})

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

it('keeps the pick across a restart while the message waits', async () => {
  const current = await chat()
  const failed = await current.workingSend()
  await waiting(current, 'WAITED', CONNECTOR)
  await failTurn(current, failed)
  await pick(current, NEW)
  await current.crashRestartHostFromDisk()
  await current.host.history({ sessionId: SESSION, direction: 'tail' })
  await current.resume()
  await runsOn(current, 'WAITED', NEW)
})

it.each([
  ['joins a running Codex turn on the same model', OLD, true],
  ['waits for its own turn when the chat’s model changed since that turn began', NEW, false]
])('a chat app’s message %s', async (_what, picked, joins) => {
  const current = await chat({ reportsModel: OLD.model, reportsEffort: OLD.effort })
  const opener = await current.workingSend()
  // Sent now, as a connector does: it joins the turn once that has opened.
  expect(await current.send('WAITED', undefined, CONNECTOR).result).toMatchObject({
    ok: true,
    value: { queued: { state: 'waiting' } }
  })
  await pick(current, picked)
  await turnOf(current, opener)
  await current.settleAccepted(opener, 'opener')
  await current.host.wakeQueuedMessages.andDeliver(SESSION)
  expect(choicesOf(current, 'WAITED')).toEqual(joins ? OLD : undefined)
  await turnOf(current, opener, 'success')
  await runsOn(current, 'WAITED', picked)
})

it('runs on the new agent’s model when the chat changed agent while the message waited', async () => {
  const codexHome = { variable: 'CODEX_HOME', path: '/private-fixture/codex' } as const
  const current = await chat({
    agent: 'claude',
    hostDeps: {
      isProviderSwitchReleased: () => true,
      resolveSwitchAccountHome: async () => codexHome
    }
  })
  const failed = await current.workingSend()
  await waiting(current, 'WAITED', CONNECTOR)
  await failTurn(current, failed)
  const onCodex = { model: 'codex-model', effort: 'medium' }
  await current.send('SWITCH', undefined, {
    targetSelection: { agent: 'codex', options: onCodex }
  }).result
  await runsOn(current, 'SWITCH', onCodex)
  const switched = current.dispatch.mock.calls.at(-1)![0].clientMessageId
  await turnOf(current, switched, 'success')
  await current.settleAccepted(switched, 'switched')
  await runsOn(current, 'WAITED', onCodex)
  expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
})

/** What the composer sends when a person picks one option. */
const pickOne = (current: QueuedMessageTestRig, key: string, value: string) =>
  current.host.setOption(QUEUED_RIG_CALLER, {
    envelope: {
      ...current.envelope({ key, value }, 'agentSession.setOption', hostTestOperationId()),
      expectedRuntimeFence: fenceOf(current)
    },
    key,
    value
  })

const optionsOf = (current: QueuedMessageTestRig, text: string) =>
  current.dispatch.mock.calls.find(([input]) => JSON.stringify(input).includes(text))?.[0]
    .executionOptions

it('runs a waiting chat app message on everything a new one would get, Fast included', async () => {
  const current = await chat()
  await pick(current, { ...OLD, fastMode: 'true' })
  const failed = await current.workingSend()
  await waiting(current, 'WAITED', CONNECTOR)
  await failTurn(current, failed)
  // The chat's Fast pick is gone with the old model.
  await pick(current, NEW)
  await current.resume()
  await runsOn(current, 'WAITED', NEW)
  const waited = current.dispatch.mock.calls.at(-1)![0].clientMessageId
  await turnOf(current, waited, 'success')
  await current.settleAccepted(waited, 'waited')
  await current.send('ARRIVES NOW', undefined, CONNECTOR).result
  await runsOn(current, 'ARRIVES NOW', NEW)
  expect(optionsOf(current, 'WAITED')).toEqual({ ...NEW, fastMode: 'false' })
  expect(optionsOf(current, 'ARRIVES NOW')).toEqual({ ...NEW, fastMode: 'false' })
})

it('runs the second message that asked for another agent on the model picked after the switch', async () => {
  const codexHome = { variable: 'CODEX_HOME', path: '/private-fixture/codex' } as const
  const current = await chat({
    agent: 'claude',
    hostDeps: {
      isProviderSwitchReleased: () => true,
      resolveSwitchAccountHome: async () => codexHome
    }
  })
  const running = await current.workingSend()
  const asked = { model: 'codex-asked', effort: 'high' }
  const onCodex = { ...CONNECTOR, targetSelection: { agent: 'codex', options: asked } } as const
  await waiting(current, 'FIRST', onCodex)
  await waiting(current, 'SECOND', onCodex)
  await turnOf(current, running, 'success')
  await current.settleAccepted(running, 'done')
  await runsOn(current, 'FIRST', asked)
  const first = current.dispatch.mock.calls.at(-1)![0].clientMessageId
  await pick(current, NEW)
  await turnOf(current, first, 'success')
  await current.settleAccepted(first, 'first')
  await runsOn(current, 'SECOND', NEW)
})

it('lets no pick land while Send now is under way', async () => {
  const current = await chat()
  const failed = await current.workingSend()
  const card = await waiting(current, 'WAITED', CONNECTOR)
  await failTurn(current, failed)
  const journal = current.journal()
  const append = journal.appendSubmission.bind(journal)
  let picked: ReturnType<typeof pickOne> | undefined
  let saved: string | undefined
  vi.spyOn(journal, 'appendSubmission').mockImplementation(async (...args) => {
    picked = pickOne(current, 'model', 'picked-late')
    const submission = await append(...args)
    saved = current.store.getRecord(SESSION)?.options?.model
    return submission
  })
  expect(await current.sendNow(card)).toMatchObject({ ok: true })
  expect(saved).toBe(OLD.model)
  expect(await picked).toMatchObject({ ok: true })
  await runsOn(current, 'WAITED', OLD)
  expect(current.store.getRecord(SESSION)?.options?.model).toBe('picked-late')
})
