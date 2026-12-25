// A deleted automation's prompt still waiting behind its bot's running turn never runs once that
// chat goes idle (#76291), whether its chat is open, unopened since a restart, or has no host yet. A
// prompt a person has since edited is theirs, and stays.
import { closeTestStores, testState } from '../../../persistence/persistence-test-harness'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { AutomationCreateInput } from '../../../../shared/automations/automation-definition'
import { AutomationService } from '../../../automations/automation-service'
import { createAutomationLaunchGate } from '../../../automations/launch/automation-launch-gate'
import { reuseAutomationChat } from '../../../automations/launch/automation-chat-session-reuse'
import { automationRunOperationId } from '../../../automations/launch/automation-run-operation'
import {
  createBotAutomationDispatcher,
  type BotAutomationSessions
} from '../../../automations/bot-automation-launch'
import { botAutomationSessions } from '../../../bots/runs/bot-automation-sessions'
import { botChatSessions } from '../../../bots/bot-chat-session'
import { botMessageBody } from '../../../bots/runs/bot-run-message-body'
import { watchBotTurnEnds } from '../../../bots/bot-run-turn-watch'
import { sendBotGroupAutomationRun } from '../../../bots/groups/bot-group-automation-run'
import type { BotGroupRuntime } from '../../../bots/groups/bot-group-runtime'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { RuntimeAutomationController } from './runtime-automation-controller'
import {
  closeDeletedAutomationRunChats,
  type DeletedAutomationRunChat
} from './runtime-automation-delete'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  agentSessionMessagePayload,
  agentSessionSendBodyFingerprint
} from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { AUTOMATION_RUN_CANCELLED_ERROR } from '../../../../shared/automations/history/automation-run'
import { isRestartContinuationMessage } from '../../../../shared/agent-session/lifecycle/stopping/agent-session-restart-continuation'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE } from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { agentSessionProviderHandleChainHead } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { agentSessionProviderHandleRoot } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_NOW as NOW,
  hostTestOperationId,
  HOST_TEST_THREAD as THREAD
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  attachTestChat,
  captureWithdrawRead,
  continueAtTestClock,
  seedChatLaunchReceipt
} from './runtime-automation-delete.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { bot, storeWith } from '../../../automations/automation-launch.test-fixture'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(`encrypted:${plaintext}`, 'utf-8'),
    decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8').slice('encrypted:'.length)
  }
}))

const CI_FINISHED = {
  triggerId: 'ci',
  source: 'github',
  event: 'ci_finished',
  key: 'ci-1',
  subject: 'stablyai/orca#1',
  occurredAt: NOW
} as const

const NO_LOOKUPS = {
  showRepo: async () => {
    throw new Error('unexpected repo lookup')
  },
  showManagedWorktree: async () => {
    throw new Error('unexpected worktree lookup')
  }
}

let rig: QueuedMessageTestRig | undefined
let extraRigs: QueuedMessageTestRig[] = []

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-automation-delete-queued-'))
  extraRigs = []
})

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  await Promise.all(extraRigs.map((extra) => extra.dispose()))
  rig = undefined
  extraRigs = []
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

async function busyChat(sessionId = bot.chatSessionId!) {
  rig = await createQueuedMessageTestRig({
    sessionId,
    location: { ...HOST_TEST_LOCATION, workspaceId: 'r1::wt1' }
  })
  const current = rig
  const turn = { provider: 'claude', sessionId: THREAD, uuid: 't1' } as const
  await current.settleAccepted(await current.workingSend(), 't1')
  current
    .providerEvents()
    .appendItem(
      turn,
      { kind: 'turn', turnId: 't1', state: 'running' },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  await current.host.flushStreamedEvents(sessionId)
  return { current, turn }
}

/** A run whose prompt waits behind the bot chat's running turn, already marked final as when a
 *  launch step timed out after the prompt was queued. */
async function queuedRun(
  wait: Partial<AutomationCreateInput> = {},
  room?: { groups: BotGroupRuntime; sessionId: string }
) {
  const chatId = room?.sessionId ?? bot.chatSessionId!
  const { current, turn } = await busyChat(chatId)
  if (room) {
    setStructuredAgentSessionHost(current.host)
  }
  const { store, automation } = await storeWith({
    prompt: 'Deleted reminder',
    bot: { botId: bot.id, runsIn: 'chat', resultsTo: 'chat' },
    ...wait
  })
  const chats = botChatSessions({
    bots: { list: () => [bot], setHome: async () => bot },
    host: async () => current.host,
    createChat: async () => {},
    showTab: async () => {},
    closeChat: async () => ({ stopped: true }),
    moveRunChat: async () => {},
    dropUnreadMail: async () => {}
  })
  const sessions = {
    ...botAutomationSessions({
      chats,
      chatTakingMail: async () => null,
      startSession: async () => 'unused',
      homeOf: () => 'owner',
      sendToGroupRoom: async (owner, sessionId, text, run) => {
        if (!room) {
          throw new Error('no group rooms here')
        }
        return sendBotGroupAutomationRun(room.groups, owner, sessionId, text, run)
      }
    }),
    release: async () => {}
  }
  const dispatcher = createBotAutomationDispatcher(sessions, {
    // The run waits on its turn as a real watch does; the queue decides whether it ever runs.
    watch: async () => ({ next: () => new Promise(() => {}), dispose: () => {} }),
    deliver: vi.fn(),
    couldNotStart: vi.fn()
  })
  const service = new AutomationService(store, { botDispatcher: dispatcher })
  const controller = new RuntimeAutomationController(store, NO_LOOKUPS)
  controller.setService(service)

  const run = wait.on
    ? await service.runForEvent(automation.id, CI_FINISHED)
    : await service.runNow(automation.id)
  if (!run) {
    throw new Error('the wait did not take its event')
  }
  await eventually(async () => {
    expect(store.listAutomationRuns(automation.id).find((r) => r.id === run.id)).toMatchObject({
      status: 'dispatched',
      chatSessionId: chatId
    })
    expect(await current.drafts()).toEqual([expect.objectContaining({ state: 'waiting' })])
  })

  await service.markDispatchResult({ runId: run.id, status: 'dispatch_failed', error: 'timed out' })
  service.stop()
  const endTurn = async () => {
    current
      .providerEvents()
      .appendItem(
        turn,
        { kind: 'turn', turnId: 't1', state: 'completed', outcome: 'success', completedAt: NOW },
        { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    await current.host.flushStreamedEvents(chatId)
  }
  return { current, controller, automation, endTurn }
}

async function runChatRig(sessionId: string): Promise<QueuedMessageTestRig> {
  const current = await createQueuedMessageTestRig({
    sessionId,
    restartable: true,
    recoveryCapsule: true
  })
  extraRigs.push(current)
  setStructuredAgentSessionHost(current.host)
  await current.store.setSessionTabVisibility(sessionId, true)
  await current.store.backfillBackgroundSessions(() => true)
  return current
}

async function sendChatMessage(
  current: QueuedMessageTestRig,
  sessionId: string,
  messageId: string,
  body: Parameters<typeof agentSessionMessagePayload>[0]
): Promise<void> {
  const fields = { body: agentSessionMessagePayload(body) }
  const envelope = current.envelope(fields, 'agentSession.send', messageId, sessionId)
  const result = await current.host.send(QUEUED_RIG_CALLER, {
    envelope: { ...envelope, expectedRuntimeFence: 1 },
    ...fields,
    body,
    userSend: true as const
  })
  expect(result).toMatchObject({ ok: true })
}

async function awaitDispatch(
  current: QueuedMessageTestRig,
  sessionId: string,
  messageId: string
): Promise<void> {
  await eventually(async () => {
    if (current.host.collaboratorsForTests().sessions.get(sessionId)?.child?.phase === 'starting') {
      current.proveOpen()
    }
    expect(current.dispatch.mock.calls.some(([call]) => call.clientMessageId === messageId)).toBe(
      true
    )
  })
}

async function startTurn(
  current: QueuedMessageTestRig,
  sessionId: string,
  messageId: string,
  turnId = 't1'
) {
  await current.settleAccepted(messageId, turnId)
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
  return turn
}

async function endTurn(
  current: QueuedMessageTestRig,
  sessionId: string,
  turn: { provider: 'claude'; sessionId: string; uuid: string },
  turnId = 't1'
): Promise<void> {
  current
    .providerEvents()
    .appendItem(
      turn,
      { kind: 'turn', turnId, state: 'completed', outcome: 'success', completedAt: NOW },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  await current.host.flushStreamedEvents(sessionId)
}

function addChatRun(
  store: Awaited<ReturnType<typeof storeWith>>['store'],
  automation: Awaited<ReturnType<typeof storeWith>>['automation'],
  sessionId: string,
  status: 'dispatched' | 'dispatch_failed' = 'dispatched'
) {
  const run = store.parts.automations.createAutomationRun(automation, NOW, 'scheduled')
  store.parts.automations.updateAutomationRun({
    runId: run.id,
    status,
    sessionKind: 'chat',
    chatSessionId: sessionId,
    dispatchedAt: NOW,
    launchedAt: NOW,
    ...(status === 'dispatch_failed' ? { error: AUTOMATION_RUN_CANCELLED_ERROR } : {})
  })
  return store.listAutomationRuns(automation.id).find((entry) => entry.id === run.id)!
}

function captureOwnedClose(controller: RuntimeAutomationController): () => Promise<void> {
  let closing: Promise<void> | undefined
  controller.closeOwnedRunChats = (host, chats) => {
    closing = closeDeletedAutomationRunChats(host, chats)
    return closing
  }
  return async () => {
    await eventually(() => expect(closing).toBeDefined())
    await closing
  }
}

async function restartContinuationMessages(
  current: QueuedMessageTestRig,
  sessionId: string
): Promise<string[]> {
  const page = await current.host.history({ sessionId, direction: 'tail' })
  if (!page.ok) {
    throw new Error('history refused')
  }
  return page.page.items.flatMap(({ body }) => {
    if (body.kind !== 'message') {
      return []
    }
    const text = body.blocks
      .flatMap((block) => (block.type === 'text' ? [block.text] : []))
      .join('\n')
    return isRestartContinuationMessage(text) ? [text] : []
  })
}

it('withdraws the queued prompt of a chat not opened since a restart, and frees its lane', async () => {
  const { current, controller, automation } = await queuedRun()
  await current.quitRestartHostProcess()
  const { host } = current
  setStructuredAgentSessionHost(host)
  // Read from the saved queue, since asking the chat for its drafts would open it.
  const queuedIn = () =>
    host.deps.store.cardsQueuedByAutomation({ automationId: automation.id, reuseSendIds: [] })
  expect(await queuedIn()).toMatchObject([{ sessionId: bot.chatSessionId }])
  expect(host.hasSession(bot.chatSessionId!)).toBe(false)

  await controller.delete(automation.id)

  await eventually(async () => expect(await queuedIn()).toEqual([]))
  await expect(host.serialize(bot.chatSessionId!, async () => 'ran')).resolves.toBe('ran')
})

it("withdraws a reused chat's queued prompt, but not one a person has since edited", async () => {
  const { current } = await busyChat()
  const chatId = bot.chatSessionId!
  setStructuredAgentSessionHost(current.host)
  const { store, automation } = await storeWith({ agentId: 'codex', reuseSession: true })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reuse only opens the chat store and host.
  const runtime = {
    openAgentSessionRecordStore: async () => current.store,
    ensureStructuredAgentSessionHost: async () => {},
    chatTabPersonOf: () => undefined,
    publishStructuredAgentSessionTab: async () => {}
  } as unknown as OrcaRuntimeService
  const launched = (at: number) => {
    const run = store.parts.automations.createAutomationRun(automation, at, 'scheduled')
    store.parts.automations.updateAutomationRun({
      runId: run.id,
      status: 'dispatched',
      sessionKind: 'chat',
      chatSessionId: chatId
    })
    return run
  }
  launched(1)
  for (const at of [2, 3]) {
    await reuseAutomationChat(runtime, {
      automation,
      run: launched(at),
      target: { ok: true, cwd: '/repo', repo: store.getRepos()[0]! },
      runs: store.listAutomationRuns(automation.id),
      gate: createAutomationLaunchGate(() => true)
    })
  }
  const page = await current.host.history({ sessionId: chatId, direction: 'tail' })
  const [edited, untouched] = page.ok ? (page.page.queuedMessages ?? []) : []
  expect(untouched).toBeDefined()
  const fields = {
    messageId: edited!.messageId,
    expectedBodyFingerprint: agentSessionSendBodyFingerprint(chatId, edited!.body),
    text: 'What I want instead'
  }
  expect(
    await current.host.queuedMessageUpdate(QUEUED_RIG_CALLER, {
      ...fields,
      envelope: current.envelope(fields, 'agentSession.queuedMessageUpdate', hostTestOperationId())
    })
  ).toMatchObject({ ok: true, value: { status: 'updated' } })

  await current.store.setSessionTabVisibility(chatId, true)
  await current.store.backfillBackgroundSessions(() => true)
  await new RuntimeAutomationController(store, NO_LOOKUPS).delete(automation.id)

  await eventually(async () =>
    expect(await current.drafts()).toEqual([
      expect.objectContaining({ messageId: edited!.messageId })
    ])
  )
  expect(current.host.hasSession(chatId)).toBe(true)
  expect(current.store.isSessionExplicitlyClosed(chatId)).toBe(false)
})

it('stops and closes a running new-chat run when its automation is deleted, and never resumes it after restart', async () => {
  const runChatId = 'automation-new-chat-running'
  const current = await runChatRig(runChatId)
  const { store, automation } = await storeWith({
    prompt: 'Run the audit',
    bot: { botId: bot.id, runsIn: 'new', resultsTo: 'chat' }
  })
  let turnsSettled = false
  let turnWatchStarted = false
  const results = {
    watch: async () => {
      const watch = watchBotTurnEnds(current.host, { waitForBackgroundWork: true })
      return {
        next: async (send: Parameters<typeof watch.next>[0]) => {
          turnWatchStarted = true
          try {
            return await watch.next(send)
          } finally {
            turnsSettled = true
          }
        },
        dispose: () => watch.dispose()
      }
    },
    deliver: vi.fn(async () => ({ status: 'completed' as const })),
    couldNotStart: vi.fn()
  }
  const sessions: BotAutomationSessions = {
    startConversation: async (_targetBot, { text, run, beforeDelivery }) => {
      const messageId = run?.messageId
      if (!messageId) {
        throw new Error('expected the run message id')
      }
      const body = botMessageBody(text, run)
      const send = {
        sessionId: runChatId,
        clientMessageId: messageId,
        fingerprint: agentSessionSendBodyFingerprint(runChatId, body)
      }
      if (beforeDelivery && !beforeDelivery()) {
        throw new Error('withdrawn')
      }
      run?.admitted?.(send)
      await sendChatMessage(current, runChatId, messageId, body)
      await awaitDispatch(current, runChatId, messageId)
      await startTurn(current, runChatId, messageId)
      return send
    },
    sendToBotChat: async () => {
      throw new Error('unused')
    },
    sendToSession: async () => {
      throw new Error('unused')
    },
    sendToChat: async () => {
      throw new Error('unused')
    },
    release: async () => {},
    homeOf: () => 'owner'
  }
  const service = new AutomationService(store, {
    botDispatcher: createBotAutomationDispatcher(sessions, results)
  })
  const controller = new RuntimeAutomationController(store, NO_LOOKUPS)
  controller.setService(service)
  const waitForClose = captureOwnedClose(controller)
  const settleWithdraw = captureWithdrawRead(current)
  try {
    const run = await service.runNow(automation.id)
    await eventually(() =>
      expect(
        store.listAutomationRuns(automation.id).find((entry) => entry.id === run.id)
      ).toMatchObject({
        status: 'dispatched',
        chatSessionId: runChatId
      })
    )
    expect(current.host.hasSession(runChatId)).toBe(true)
    await eventually(() => expect(turnWatchStarted).toBe(true))

    await controller.delete(automation.id)
    await waitForClose()
    await settleWithdraw()

    expect(current.host.hasSession(runChatId)).toBe(false)
    expect(current.store.isSessionExplicitlyClosed(runChatId)).toBe(true)
    expect(await current.restartOffers()).toEqual([])
    expect(results.deliver).not.toHaveBeenCalled()
    await eventually(() => expect(turnsSettled).toBe(true))
    expect(results.deliver).not.toHaveBeenCalled()

    await current.quitRestartHostProcess()
    setStructuredAgentSessionHost(current.host)
    const dispatchesBefore = current.dispatch.mock.calls.length
    const continued = await continueAtTestClock(current)
    expect(continued.continued.size).toBe(0)
    expect(await current.restartOffers()).toEqual([])
    expect(current.dispatch.mock.calls.length).toBe(dispatchesBefore)
    expect(await restartContinuationMessages(current, runChatId)).toEqual([])
  } finally {
    service.stop()
  }
})

it('closes a cancelled run chat that had a restart offer so it never resumes after restart', async () => {
  const runChatId = 'automation-new-chat-cancelled'
  const current = await runChatRig(runChatId)
  const { store, automation } = await storeWith({
    prompt: 'Run the audit',
    bot: { botId: bot.id, runsIn: 'new', resultsTo: 'chat' }
  })
  const run = addChatRun(store, automation, runChatId, 'dispatch_failed')
  const messageId = automationRunOperationId(run, 'run-message')
  await sendChatMessage(current, runChatId, messageId, {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'Run the audit' }],
    origin: 'automation-run'
  })
  await awaitDispatch(current, runChatId, messageId)
  await startTurn(current, runChatId, messageId, 't1')
  await current.quitRestartHostProcess()
  setStructuredAgentSessionHost(current.host)
  expect(await current.restartOffers()).toEqual([expect.objectContaining({ sessionId: runChatId })])
  const settleWithdraw = captureWithdrawRead(current)

  await new RuntimeAutomationController(store, NO_LOOKUPS).delete(automation.id)

  await eventually(async () => {
    expect(current.store.isSessionExplicitlyClosed(runChatId)).toBe(true)
    expect(await current.host.deps.recoveryCapsule!.holds(runChatId)).toBe(false)
  })
  await settleWithdraw()
  await current.quitRestartHostProcess()
  setStructuredAgentSessionHost(current.host)
  expect(await current.host.deps.recoveryCapsule!.holds(runChatId)).toBe(false)
  const dispatchesBefore = current.dispatch.mock.calls.length
  const continued = await continueAtTestClock(current)
  expect(continued.continued.size).toBe(0)
  expect(await current.host.deps.recoveryCapsule!.holds(runChatId)).toBe(false)
  expect(current.dispatch.mock.calls.length).toBe(dispatchesBefore)
  expect(await restartContinuationMessages(current, runChatId)).toEqual([])
})

it('leaves a new-chat run open when a person took over its chat', async () => {
  const runChatId = 'automation-new-chat-taken-over'
  const current = await runChatRig(runChatId)
  const { store, automation } = await storeWith({
    prompt: 'Run the audit',
    bot: { botId: bot.id, runsIn: 'new', resultsTo: 'chat' }
  })
  const run = addChatRun(store, automation, runChatId)
  const messageId = automationRunOperationId(run, 'run-message')
  await sendChatMessage(current, runChatId, messageId, {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'Run the audit' }],
    origin: 'automation-run'
  })
  await awaitDispatch(current, runChatId, messageId)
  const firstTurn = await startTurn(current, runChatId, messageId, 't1')
  await endTurn(current, runChatId, firstTurn, 't1')

  const followed = current.send('What did you find?')
  await followed.result
  await awaitDispatch(current, runChatId, followed.id)
  await startTurn(current, runChatId, followed.id, 't2')

  const controller = new RuntimeAutomationController(store, NO_LOOKUPS)
  const waitForClose = captureOwnedClose(controller)
  const settleWithdraw = captureWithdrawRead(current)
  await controller.delete(automation.id)
  await waitForClose()
  await settleWithdraw()

  expect(current.host.hasSession(runChatId)).toBe(true)
  expect(current.store.isSessionExplicitlyClosed(runChatId)).toBe(false)
  expect(current.host.collaboratorsForTests().sessions.get(runChatId)?.child).toBeTruthy()
})

it('keeps a shared chat open with its active turn and only withdraws its queued prompt', async () => {
  const { current, controller, automation } = await queuedRun()
  const chatId = bot.chatSessionId!
  setStructuredAgentSessionHost(current.host)
  expect(current.host.collaboratorsForTests().sessions.get(chatId)?.child).toBeTruthy()
  await current.host.setSessionTabVisibility(chatId, true)
  await current.store.backfillBackgroundSessions(() => true)
  let ownChatCloseCalled = false
  controller.closeOwnedRunChats = (host, chats) => {
    ownChatCloseCalled = true
    return closeDeletedAutomationRunChats(host, chats)
  }

  await controller.delete(automation.id)

  await eventually(async () => expect(await current.drafts()).toEqual([]))
  expect(ownChatCloseCalled).toBe(false)
  expect(current.host.hasSession(chatId)).toBe(true)
  expect(current.store.isSessionExplicitlyClosed(chatId)).toBe(false)
  expect(current.host.collaboratorsForTests().sessions.get(chatId)?.child).toBeTruthy()
})

it('closes a non-bot fresh-launch chat after automatic continuation messages once its receipt names the opener', async () => {
  const runChatId = 'automation-non-bot-fresh'
  const current = await runChatRig(runChatId)
  const { store, automation } = await storeWith({
    prompt: 'Run non-bot',
    agentId: 'codex',
    launchSetupPatch: { surface: 'chat' }
  })
  const run = addChatRun(store, automation, runChatId)
  const openingId = hostTestOperationId()
  await sendChatMessage(current, runChatId, openingId, {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'Run non-bot' }]
  })
  await awaitDispatch(current, runChatId, openingId)
  const openingTurn = await startTurn(current, runChatId, openingId, 't1')
  await endTurn(current, runChatId, openingTurn, 't1')
  await seedChatLaunchReceipt(current, run, runChatId, openingId)

  const restartId = hostTestOperationId()
  await sendChatMessage(current, runChatId, restartId, {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'Continue after restart' }],
    origin: 'restart-continuation'
  })
  await awaitDispatch(current, runChatId, restartId)
  const restartTurn = await startTurn(current, runChatId, restartId, 't2')
  await endTurn(current, runChatId, restartTurn, 't2')

  const continueId = hostTestOperationId()
  await sendChatMessage(current, runChatId, continueId, {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE }]
  })
  await awaitDispatch(current, runChatId, continueId)
  await startTurn(current, runChatId, continueId, 't3')

  const controller = new RuntimeAutomationController(store, NO_LOOKUPS)
  const waitForClose = captureOwnedClose(controller)
  const settleWithdraw = captureWithdrawRead(current)
  await controller.delete(automation.id)
  await waitForClose()
  await settleWithdraw()
  expect(current.host.hasSession(runChatId)).toBe(false)
  expect(current.store.isSessionExplicitlyClosed(runChatId)).toBe(true)
})

it('keeps a non-bot fresh-launch chat open when its receipt is missing and a person wrote in it', async () => {
  const runChatId = 'automation-non-bot-missing-receipt'
  const current = await runChatRig(runChatId)
  const { store, automation } = await storeWith({
    prompt: 'Run non-bot',
    agentId: 'codex',
    launchSetupPatch: { surface: 'chat' }
  })
  addChatRun(store, automation, runChatId)
  const followed = current.send('I will take over this chat')
  await followed.result
  await awaitDispatch(current, runChatId, followed.id)
  await startTurn(current, runChatId, followed.id, 't1')

  const controller = new RuntimeAutomationController(store, NO_LOOKUPS)
  const waitForClose = captureOwnedClose(controller)
  const settleWithdraw = captureWithdrawRead(current)
  await controller.delete(automation.id)
  await waitForClose()
  await settleWithdraw()
  expect(current.host.hasSession(runChatId)).toBe(true)
  expect(current.store.isSessionExplicitlyClosed(runChatId)).toBe(false)
  expect(current.host.collaboratorsForTests().sessions.get(runChatId)?.child).toBeTruthy()
})

it('keeps guarded Bot Home, thread-linked, teammate-tab and externally bound chats open', async () => {
  const current = await runChatRig('guard-primary')
  const homeId = bot.chatSessionId!
  const threadLinkedId = 'guard-thread-linked'
  const teammateTabId = 'guard-teammate-tab'
  const externallyBoundId = 'guard-externally-bound'
  await attachTestChat(current, homeId, 'guard-home-thread')
  await attachTestChat(current, threadLinkedId, 'guard-linked-thread')
  await attachTestChat(current, teammateTabId, 'guard-teammate-thread')
  await attachTestChat(current, externallyBoundId, 'guard-external-thread')
  const db = new OrchestrationDb(':memory:')
  try {
    db.botConversationActsFor.recordBotConversationActsFor(externallyBoundId, {
      actsFor: [],
      automationId: 'another-automation'
    })
    const runtime = {
      currentLocalStructuredSessionPresentation: () => null,
      captureStructuredAgentSessionPresentation: () => ({ raw: null, saved: [] }),
      retireStructuredAgentSessionTabFromSnapshot: vi.fn(),
      removeCapturedStructuredSessionSavedTabs: vi.fn(),
      chatTabPersonOf: () => 'owner',
      chatTabPeople: (id: string) =>
        id === teammateTabId ? ['owner', 'teammate:bot:acct'] : ['owner'],
      closeChatTabs: vi.fn(async () => ({ hostList: true })),
      getExternalConversationSeam: () => ({
        linkForSession: (id: string) => (id === threadLinkedId ? { sessionId: id } : undefined)
      })
    } as unknown as OrcaRuntimeService
    const chats: DeletedAutomationRunChat[] = [
      homeId,
      threadLinkedId,
      teammateTabId,
      externallyBoundId
    ].map((sessionId) => ({
      sessionId,
      automationId: 'deleted-automation',
      runId: `run-${sessionId}`,
      runMessageId: `message-${sessionId}`,
      runCreatedAt: NOW
    }))
    await closeDeletedAutomationRunChats(current.host, chats, {
      runtime,
      bots: { list: () => [bot] },
      getExistingOrchestrationDb: () => db,
      listAutomations: () => []
    })
    for (const sessionId of [homeId, threadLinkedId, teammateTabId, externallyBoundId]) {
      expect(current.host.isSessionTabVisible(sessionId)).toBe(true)
      expect(current.store.isSessionExplicitlyClosed(sessionId)).toBe(false)
      expect(current.store.getConversation(sessionId)).not.toBeNull()
    }
    expect(runtime.closeChatTabs).not.toHaveBeenCalled()
  } finally {
    db.close()
  }
})

it('does not close or dismiss recovery for a wait removed by --once', async () => {
  const runChatId = 'automation-new-chat-once'
  const current = await runChatRig(runChatId)
  const { store, automation } = await storeWith({
    prompt: 'Run the audit',
    bot: { botId: bot.id, runsIn: 'new', resultsTo: 'chat' }
  })
  const run = addChatRun(store, automation, runChatId)
  const messageId = automationRunOperationId(run, 'run-message')
  await sendChatMessage(current, runChatId, messageId, {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'Run the audit' }],
    origin: 'automation-run'
  })
  await awaitDispatch(current, runChatId, messageId)
  await startTurn(current, runChatId, messageId, 't1')
  const record = current.store.getRecord(runChatId)!
  const head = agentSessionProviderHandleChainHead(record.providerHandleChain)
  if (!head) {
    throw new Error('expected a provider handle')
  }
  await current.host.deps.recoveryCapsule!.record(
    [
      {
        sessionId: runChatId,
        work: { kind: 'turn', id: 't1' },
        recordedAt: NOW,
        trigger: 'quit',
        providerHandleRoot: agentSessionProviderHandleRoot(head.handle),
        teardownId: 'teardown-once-test',
        latestUserItemId: null
      }
    ],
    NOW
  )
  const capsule = current.host.deps.recoveryCapsule!
  const offersBefore = await capsule.list(NOW)
  expect(offersBefore).toEqual([expect.objectContaining({ sessionId: runChatId })])
  const controller = new RuntimeAutomationController(store, NO_LOOKUPS)
  let ownChatCloseCalled = false
  controller.closeOwnedRunChats = () => {
    ownChatCloseCalled = true
  }

  await controller.removeEndedWait(automation.id)

  expect(ownChatCloseCalled).toBe(false)
  expect(store.listAutomations()).toEqual([])
  expect(current.host.hasSession(runChatId)).toBe(true)
  expect(current.store.isSessionExplicitlyClosed(runChatId)).toBe(false)
  expect(current.host.collaboratorsForTests().sessions.get(runChatId)?.child).toBeTruthy()
  expect(await capsule.holds(runChatId)).toBe(true)
  expect(await capsule.list(NOW)).toEqual(offersBefore)
})
