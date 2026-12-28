import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { closeTestStores, testState } from '../../../persistence/persistence-test-harness'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { createDeletedAutomationLaunchSkip } from './deleted-automation-launch-skip'
import {
  continueStructuredAgentSessionsAtLaunch,
  structuredAgentSessionLaunchContinuationDeps
} from './structured-agent-session-launch-continuation'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_THREAD as THREAD,
  hostTestMessage,
  hostTestOperationId
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { createTestParams } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-create.test-fixture'
import { activeProviderContext } from '#shared/agent-session/conversation-context/agent-session-provider-context'
import { agentSessionMessagePayload } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import type { Automation } from '#shared/automations/automation-definition'
import { bot, storeWith } from '../../../automations/automation-launch.test-fixture'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(`encrypted:${plaintext}`, 'utf-8'),
    decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8').slice('encrypted:'.length)
  }
}))

let rigs: QueuedMessageTestRig[] = []
let db: OrchestrationDb | undefined

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-deleted-automation-skip-'))
  rigs = []
  db = new OrchestrationDb(':memory:')
})

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await Promise.all(rigs.map((rig) => rig.dispose()))
  rigs = []
  db?.close()
  db = undefined
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

type RigProbeOwner = NonNullable<Parameters<typeof createQueuedMessageTestRig>[0]>['probeOwner']

async function attachRig(
  sessionId: string,
  options: { restartable?: boolean; probeOwner?: RigProbeOwner } = {}
): Promise<QueuedMessageTestRig> {
  const restartable = options.restartable ?? true
  const current = await createQueuedMessageTestRig({
    sessionId,
    ...(restartable ? { restartable: true as const } : {}),
    ...(options.probeOwner ? { probeOwner: options.probeOwner } : {}),
    recoveryCapsule: true
  })
  rigs.push(current)
  setStructuredAgentSessionHost(current.host)
  await current.store.setSessionTabVisibility(sessionId, true)
  await current.store.backfillBackgroundSessions(() => true)
  return current
}

function automationMessage(text: string) {
  return {
    kind: 'message' as const,
    role: 'user' as const,
    blocks: [{ type: 'text' as const, text }],
    origin: 'automation-run' as const
  }
}

async function sendMessage(
  current: QueuedMessageTestRig,
  sessionId: string,
  messageId: string,
  body: ReturnType<typeof automationMessage> | ReturnType<typeof hostTestMessage>,
  person = false
): Promise<void> {
  const fields = { body: agentSessionMessagePayload(body) }
  const envelope = current.envelope(fields, 'agentSession.send', messageId, sessionId)
  const result = await current.host.send(QUEUED_RIG_CALLER, {
    envelope: { ...envelope, expectedRuntimeFence: 1 },
    ...fields,
    body,
    ...(person ? { userSend: true as const } : {})
  })
  expect(result).toMatchObject({ ok: true })
}

async function awaitDispatched(
  current: QueuedMessageTestRig,
  sessionId: string,
  messageId: string
): Promise<void> {
  await eventually(() => {
    if (current.host.collaboratorsForTests().sessions.get(sessionId)?.child?.phase === 'starting') {
      current.proveOpen()
    }
    expect(current.dispatch.mock.calls.some(([call]) => call.clientMessageId === messageId)).toBe(
      true
    )
  })
}

async function settleAccepted(
  current: QueuedMessageTestRig,
  sessionId: string,
  messageId: string,
  itemId: string
): Promise<void> {
  const head = activeProviderContext(current.store.getRecord(sessionId)!)?.head
  await current.host.mutations.settleLateDispatch({
    sessionId,
    clientMessageId: messageId,
    providerIdentity: {
      provider: 'codex',
      threadId: head?.handle.nativeId ?? THREAD,
      turnId: `turn-${itemId}`,
      ordinal: 0
    }
  })
}

async function startRunningTurn(
  current: QueuedMessageTestRig,
  sessionId: string,
  messageId: string,
  turnId = 't1'
): Promise<void> {
  await settleAccepted(current, sessionId, messageId, turnId)
  const turn = { provider: 'claude', sessionId: THREAD, uuid: turnId } as const
  current
    .providerEvents()
    .appendItem(
      turn,
      { kind: 'turn', turnId, state: 'running' },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  await current.host.flushStreamedEvents(sessionId)
  await eventually(() =>
    expect(current.host.collaboratorsForTests().sessions.get(sessionId)?.child?.phase).toBe('ready')
  )
}

async function botNewChat(
  automation: Automation,
  options: {
    personMessage?: 'accepted' | 'queued'
    recordAutomation?: boolean
    probeOwner?: RigProbeOwner
  } = {}
): Promise<{ current: QueuedMessageTestRig; chatId: string }> {
  const chatId = `bot-new-${++chatSeq}`
  const current = await attachRig(
    chatId,
    options.probeOwner ? { probeOwner: options.probeOwner } : {}
  )
  db!.botConversationActsFor.recordBotConversationActsFor(chatId, {
    actsFor: [{ kind: 'owner' }],
    ...(options.recordAutomation === false ? {} : { automationId: automation.id })
  })
  if (options.personMessage === 'accepted') {
    const messageId = await current.workingSend({ sessionId: chatId })
    await startRunningTurn(current, chatId, messageId, 'human')
    return { current, chatId }
  }
  const messageId = hostTestOperationId()
  await sendMessage(current, chatId, messageId, automationMessage('Run the audit'))
  await awaitDispatched(current, chatId, messageId)
  await startRunningTurn(current, chatId, messageId, 't1')
  if (options.personMessage === 'queued') {
    const queued = await current.send('follow up', 'queue-if-active', { sessionId: chatId }).result
    expect(queued).toMatchObject({ ok: true })
  }
  return { current, chatId }
}

async function nonBotNewChat(
  automationId: string | undefined
): Promise<{ current: QueuedMessageTestRig; chatId: string }> {
  const current = await attachRig('rig-anchor')
  const chatId = `non-bot-${++chatSeq}`
  const messageId = hostTestOperationId()
  const firstMessage = { clientMessageId: messageId, body: hostTestMessage('Run the audit') }
  const created = await current.host.create(
    QUEUED_RIG_CALLER,
    createTestParams(firstMessage, automationId ? { automationId } : {}, chatId),
    { firstMessage }
  )
  expect(created).toMatchObject({ ok: true })
  await current.store.setSessionTabVisibility(chatId, true)
  await current.store.backfillBackgroundSessions(() => true)
  await awaitDispatched(current, chatId, messageId)
  await startRunningTurn(current, chatId, messageId, 't1')
  return { current, chatId }
}

let chatSeq = 0

function skipFor(
  current: QueuedMessageTestRig,
  listAutomations: () => readonly Automation[] | null | undefined,
  getOrchestrationDb: () => Promise<OrchestrationDb | null> = async () => db ?? null
) {
  return createDeletedAutomationLaunchSkip({
    store: current.store,
    readers: current.host.deps.journalDatabase.readers,
    getOrchestrationDb,
    listAutomations
  })
}

function continuationDeps(
  current: QueuedMessageTestRig,
  skipAutomatic?: (sessionId: string) => boolean | Promise<boolean>,
  crashedSessionId?: string
) {
  const deps = structuredAgentSessionLaunchContinuationDeps(current.host, () => true, skipAutomatic)
  if (!deps) {
    throw new Error('expected a structured agent-session host')
  }
  const store = crashedSessionId
    ? {
        listHeldSessionIds: () => deps.store.listHeldSessionIds(),
        isSessionExplicitlyClosed: (id: string) =>
          deps.store.isSessionExplicitlyClosed?.(id) ?? false,
        readOnly: deps.store.readOnly,
        replacedRuntime: (id: string) =>
          id === crashedSessionId
            ? { fence: 1, runtime: 'crashed-runtime', runtimeEnd: 'crash' as const }
            : deps.store.replacedRuntime(id)
      }
    : deps.store
  return {
    ...deps,
    store,
    startedAt: NOW,
    previousRunStartedAt: async () => NOW - 1_000
  }
}

async function continueAutomatically(
  current: QueuedMessageTestRig,
  skipAutomatic?: (sessionId: string) => boolean | Promise<boolean>,
  crashedSessionId?: string
) {
  return await continueStructuredAgentSessionsAtLaunch(
    continuationDeps(current, skipAutomatic, crashedSessionId)
  )
}

let acceptSeq = 0

async function acceptNextDispatch(
  current: QueuedMessageTestRig,
  sessionId: string,
  before: number
): Promise<void> {
  await eventually(() => expect(current.dispatch.mock.calls.length).toBeGreaterThan(before))
  const [call] = current.dispatch.mock.calls[before]!
  await settleAccepted(current, sessionId, call.clientMessageId, `continuation-${++acceptSeq}`)
}

async function continueAutomaticallyAccepted(
  current: QueuedMessageTestRig,
  sessionId: string,
  skipAutomatic?: (sessionId: string) => boolean | Promise<boolean>
) {
  const before = current.dispatch.mock.calls.length
  const pending = continueAutomatically(current, skipAutomatic)
  await acceptNextDispatch(current, sessionId, before)
  return await pending
}

async function continueAutomaticallySkipped(
  current: QueuedMessageTestRig,
  skipAutomatic: (sessionId: string) => boolean | Promise<boolean>,
  crashedSessionId?: string
): Promise<{ result: Awaited<ReturnType<typeof continueAutomatically>>; dispatched: number }> {
  const before = current.dispatch.mock.calls.length
  const previous = current.dispatch.getMockImplementation()
  current.dispatch.mockImplementation(async (call) => {
    const head = activeProviderContext(current.store.getRecord(call.sessionId)!)?.head
    return {
      state: 'accepted' as const,
      providerIdentity: {
        provider: 'codex' as const,
        threadId: head?.handle.nativeId ?? THREAD,
        turnId: `turn-unexpected-${++acceptSeq}`,
        ordinal: 0
      }
    }
  })
  try {
    const result = await continueAutomatically(current, skipAutomatic, crashedSessionId)
    return { result, dispatched: current.dispatch.mock.calls.length - before }
  } finally {
    if (previous) {
      current.dispatch.mockImplementation(previous)
    }
  }
}

async function manualContinueAccepted(current: QueuedMessageTestRig, sessionId: string) {
  const before = current.dispatch.mock.calls.length
  const pending = current.host.restartResume.continueAfterRestart([sessionId], 'owner')
  await acceptNextDispatch(current, sessionId, before)
  return await pending
}

async function restartWithOffers(current: QueuedMessageTestRig): Promise<void> {
  await current.quitRestartHostProcess()
  setStructuredAgentSessionHost(current.host)
}

it('skips automatic continuation for a deleted bot automation new chat nobody wrote in, and keeps manual resume', async () => {
  const { store, automation } = await storeWith({
    bot: { botId: bot.id, runsIn: 'new', resultsTo: 'chat' }
  })
  const { current, chatId } = await botNewChat(automation)
  await restartWithOffers(current)
  expect(await current.restartOffers()).toContainEqual(
    expect.objectContaining({ sessionId: chatId })
  )
  store.deleteAutomation(automation.id)

  const { result, dispatched } = await continueAutomaticallySkipped(
    current,
    skipFor(current, () => store.listAutomations())
  )

  expect(dispatched).toBe(0)

  expect(result.continued.has(chatId)).toBe(false)
  expect(result.answer?.sessions).toContainEqual(expect.objectContaining({ sessionId: chatId }))
  expect(await current.host.deps.recoveryCapsule!.holds(chatId)).toBe(true)
  expect(await current.restartOffers()).toContainEqual(
    expect.objectContaining({ sessionId: chatId })
  )
  expect(current.host.hasSession(chatId)).toBe(false)
  const manual = await manualContinueAccepted(current, chatId)
  expect(manual.resumed).toContainEqual(
    expect.objectContaining({ sessionId: chatId, outcome: 'resumed' })
  )
})

it('still auto-continues a bot automation new chat while its automation exists', async () => {
  const { store, automation } = await storeWith({
    bot: { botId: bot.id, runsIn: 'new', resultsTo: 'chat' }
  })
  const { current, chatId } = await botNewChat(automation)
  await restartWithOffers(current)

  const result = await continueAutomaticallyAccepted(
    current,
    chatId,
    skipFor(current, () => store.listAutomations())
  )

  expect(result.continued.has(chatId)).toBe(true)
})

it.each(['accepted', 'queued'] as const)(
  'still auto-continues a deleted bot automation chat after a person wrote (%s)',
  async (personMessage) => {
    const { store, automation } = await storeWith({
      bot: { botId: bot.id, runsIn: 'new', resultsTo: 'chat' }
    })
    const { current, chatId } = await botNewChat(automation, { personMessage })
    await restartWithOffers(current)
    store.deleteAutomation(automation.id)

    const result = await continueAutomaticallyAccepted(
      current,
      chatId,
      skipFor(current, () => store.listAutomations())
    )

    expect(result.continued.has(chatId)).toBe(true)
  }
)

it('skips a deleted non-bot fresh-launch chat nobody wrote in and keeps manual resume', async () => {
  const { store, automation } = await storeWith({
    workspaceMode: 'existing',
    workspaceId: 'rig::anchor'
  })
  const { current, chatId } = await nonBotNewChat(automation.id)
  expect(current.store.getRecord(chatId)?.automationId).toBe(automation.id)
  await restartWithOffers(current)
  expect(await current.restartOffers()).toContainEqual(
    expect.objectContaining({ sessionId: chatId })
  )
  store.deleteAutomation(automation.id)

  const { result, dispatched } = await continueAutomaticallySkipped(
    current,
    skipFor(current, () => store.listAutomations())
  )

  expect(dispatched).toBe(0)

  expect(result.continued.has(chatId)).toBe(false)
  expect(result.answer?.sessions).toContainEqual(expect.objectContaining({ sessionId: chatId }))
  expect(await current.host.deps.recoveryCapsule!.holds(chatId)).toBe(true)
  expect(current.host.hasSession(chatId)).toBe(false)
  const manual = await manualContinueAccepted(current, chatId)
  expect(manual.resumed).toContainEqual(
    expect.objectContaining({ sessionId: chatId, outcome: 'resumed' })
  )
})

it('still auto-continues a non-bot fresh-launch chat when its automation exists', async () => {
  const { store, automation } = await storeWith()
  const { current, chatId } = await nonBotNewChat(automation.id)
  await restartWithOffers(current)

  const result = await continueAutomaticallyAccepted(
    current,
    chatId,
    skipFor(current, () => store.listAutomations())
  )

  expect(result.continued.has(chatId)).toBe(true)
})

it('still auto-continues a deleted non-bot fresh-launch chat when a person wrote in it', async () => {
  const { store, automation } = await storeWith()
  const { current, chatId } = await nonBotNewChat(automation.id)
  const personMessageId = hostTestOperationId()
  await sendMessage(current, chatId, personMessageId, hostTestMessage('What did you find?'), true)
  await restartWithOffers(current)
  store.deleteAutomation(automation.id)

  const result = await continueAutomaticallyAccepted(
    current,
    chatId,
    skipFor(current, () => store.listAutomations())
  )

  expect(result.continued.has(chatId)).toBe(true)
})

it('still auto-continues a deleted non-bot reused chat without the automation marker', async () => {
  const { store, automation } = await storeWith({ reuseSession: true })
  const { current, chatId } = await nonBotNewChat(undefined)
  await restartWithOffers(current)
  store.deleteAutomation(automation.id)

  const result = await continueAutomaticallyAccepted(
    current,
    chatId,
    skipFor(current, () => store.listAutomations())
  )

  expect(result.continued.has(chatId)).toBe(true)
})

it('still auto-continues a deleted bot Home Chat without the automation marker', async () => {
  const { store, automation } = await storeWith({
    bot: { botId: bot.id, runsIn: 'chat', resultsTo: 'chat' }
  })
  const { current, chatId } = await botNewChat(automation, { recordAutomation: false })
  await restartWithOffers(current)
  store.deleteAutomation(automation.id)

  const result = await continueAutomaticallyAccepted(
    current,
    chatId,
    skipFor(current, () => store.listAutomations())
  )

  expect(result.continued.has(chatId)).toBe(true)
})

it('skips after a crash restart from disk and keeps the manual offer', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  try {
    const { store, automation } = await storeWith({
      bot: { botId: bot.id, runsIn: 'new', resultsTo: 'chat' }
    })
    const { current, chatId } = await botNewChat(automation, {
      probeOwner: async () => ({ outcome: 'pid-absent' })
    })
    await current.crashRestartHostFromDisk()
    setStructuredAgentSessionHost(current.host)
    await current.host.reconcileRestartLeases()
    store.deleteAutomation(automation.id)
    expect(await current.host.deps.recoveryCapsule!.holds(chatId)).toBe(false)

    const { result, dispatched } = await continueAutomaticallySkipped(
      current,
      skipFor(current, () => store.listAutomations()),
      chatId
    )

    expect(dispatched).toBe(0)

    expect(result.continued.has(chatId)).toBe(false)
    expect(await current.host.deps.recoveryCapsule!.holds(chatId)).toBe(true)
    expect(await current.restartOffers()).toContainEqual(
      expect.objectContaining({ sessionId: chatId })
    )
    const manual = await manualContinueAccepted(current, chatId)
    expect(manual.resumed).toContainEqual(
      expect.objectContaining({ sessionId: chatId, outcome: 'resumed' })
    )
  } finally {
    vi.useRealTimers()
  }
})

it.each([undefined, 'throws'] as const)(
  'fails open when the automation list is unavailable (%s)',
  async (mode) => {
    const { store, automation } = await storeWith({
      bot: { botId: bot.id, runsIn: 'new', resultsTo: 'chat' }
    })
    const { current, chatId } = await botNewChat(automation)
    await restartWithOffers(current)
    store.deleteAutomation(automation.id)

    const result = await continueAutomaticallyAccepted(
      current,
      chatId,
      skipFor(current, () => {
        if (mode === 'throws') {
          throw new Error('automation storage unavailable')
        }
        return undefined
      })
    )

    expect(result.continued.has(chatId)).toBe(true)
  }
)

it('does not skip when another existing automation targets this chat', async () => {
  const { store, automation } = await storeWith({
    bot: { botId: bot.id, runsIn: 'new', resultsTo: 'chat' }
  })
  const { current, chatId } = await botNewChat(automation)
  await restartWithOffers(current)
  store.deleteAutomation(automation.id)
  const other: Automation = {
    ...automation,
    id: 'other-automation',
    bot: { ...automation.bot!, chat: { sessionId: chatId, title: 'Chat' }, runsIn: 'chat' }
  }

  const result = await continueAutomaticallyAccepted(
    current,
    chatId,
    skipFor(current, () => [other])
  )

  expect(result.continued.has(chatId)).toBe(true)
})

it('still auto-continues a deleted automation chat after a person edits a queued agent message that was accepted', async () => {
  const { store, automation } = await storeWith()
  const { current, chatId } = await nonBotNewChat(automation.id)
  const queuedResult = await current.send('queued agent follow-up', 'queue-if-active', {
    internal: true,
    sessionId: chatId
  }).result
  expect(queuedResult).toMatchObject({ ok: true, value: { queued: {} } })
  if (!queuedResult.ok || !('queued' in queuedResult.value)) {
    throw new Error('expected the automation follow-up to queue')
  }
  const queuedId = queuedResult.value.queued.messageId
  const card = await Promise.resolve(current.journal(chatId).queuedMessages.get(queuedId))
  expect(card).toMatchObject({ state: 'waiting', unattended: true })
  const edit = {
    messageId: queuedId,
    expectedBodyFingerprint: card!.fingerprint,
    text: 'Edited by a person'
  }
  expect(
    await current.host.queued.queuedMessageUpdate(QUEUED_RIG_CALLER, {
      ...edit,
      typedBy: { by: 'host' },
      envelope: current.envelope(
        edit,
        'agentSession.queuedMessageUpdate',
        hostTestOperationId(),
        chatId
      )
    })
  ).toMatchObject({ ok: true, value: { status: 'updated' } })
  expect(
    (await Promise.resolve(current.journal(chatId).queuedMessages.get(queuedId)))?.body.typedBy
  ).toEqual({ by: 'host' })

  const before = current.dispatch.mock.calls.length
  current
    .providerEvents()
    .appendItem(
      { provider: 'claude', sessionId: THREAD, uuid: 't1' },
      { kind: 'turn', turnId: 't1', state: 'completed', outcome: 'success', completedAt: NOW + 1 },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  await current.host.flushStreamedEvents(chatId)
  await eventually(() => expect(current.dispatch.mock.calls.length).toBeGreaterThan(before))
  const dispatched = current.dispatch.mock.calls[before]![0]
  await startRunningTurn(current, chatId, dispatched.clientMessageId, 'edited')
  expect(await current.journal(chatId).reads.submission(dispatched.clientMessageId)).toMatchObject({
    dispatchState: 'accepted',
    queuedMessageId: queuedId
  })

  await restartWithOffers(current)
  store.deleteAutomation(automation.id)

  const { result, dispatched: continued } = await continueAutomaticallySkipped(
    current,
    skipFor(current, () => store.listAutomations())
  )

  expect(continued).toBe(1)
  expect(result.continued.has(chatId)).toBe(true)
})
