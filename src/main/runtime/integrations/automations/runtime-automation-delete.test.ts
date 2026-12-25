// A deleted automation's prompt still waiting behind its bot's running turn never runs once that
// chat goes idle (#76291), whether its chat is open, unopened since a restart, or has no host yet. A
// prompt a person has since edited is theirs, and stays.
import { closeTestStores, testState } from '../../../persistence/persistence-test-harness'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { AutomationCreateInput } from '../../../../shared/automations/automation-definition'
import { EVENT_ONLY_SCHEDULE } from '../../../../shared/automation-event-triggers'
import { AutomationService } from '../../../automations/automation-service'
import { createAutomationLaunchGate } from '../../../automations/launch/automation-launch-gate'
import { reuseAutomationChat } from '../../../automations/launch/automation-chat-session-reuse'
import { automationRunOperationId } from '../../../automations/launch/automation-run-operation'
import { cancelAutomationRun } from '../../../automations/run-history/automation-run-cancel'
import { createBotAutomationDispatcher } from '../../../automations/bot-automation-launch'
import { botAutomationSessions } from '../../../bots/bot-automation-sessions'
import { botChatSessions } from '../../../bots/bot-chat-session'
import { sendBotGroupAutomationRun } from '../../../bots/bot-group-automation-run'
import { room as groupRoom, setup } from '../../../bots/bot-group-recovery.test-fixture'
import type { BotGroupRuntime } from '../../../bots/bot-group-runtime'
import { deleteAutomationRecordingCancelledWait } from '../../../bots/bot-wait-cancel'
import { settlesWithdrawnGroupTurns } from '../../construction/lazy-bot-runtime-hosts'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { RuntimeAutomationController } from './runtime-automation-controller'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { agentSessionSendBodyFingerprint } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_NOW as NOW,
  hostTestOperationId,
  HOST_TEST_THREAD as THREAD
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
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

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-automation-delete-queued-'))
})

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = undefined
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

/** A non-bot reuse-session automation queued behind a real running chat turn. */
async function queueReusedPrompt() {
  const { current, turn } = await busyChat()
  const chatId = bot.chatSessionId!
  setStructuredAgentSessionHost(current.host)
  const { store, automation } = await storeWith({
    agentId: 'codex',
    reuseSession: true,
    prompt: 'Automation queued prompt'
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reuse only opens the chat store and host.
  const runtime = {
    openAgentSessionRecordStore: async () => current.store,
    ensureStructuredAgentSessionHost: async () => {},
    chatTabPersonOf: () => undefined,
    publishStructuredAgentSessionTab: async () => {}
  } as unknown as OrcaRuntimeService
  const launched = (at: number, status: 'dispatched' | 'completed' = 'dispatched') => {
    const run = store.createAutomationRun(automation, at, 'scheduled')
    store.updateAutomationRun({
      runId: run.id,
      status,
      sessionKind: 'chat',
      chatSessionId: chatId
    })
    return run
  }
  launched(1, 'completed')
  const run = launched(2)
  await reuseAutomationChat(runtime, {
    automation,
    run,
    target: { ok: true, cwd: '/repo', repo: store.getRepos()[0]! },
    runs: store.listAutomationRuns(automation.id),
    gate: createAutomationLaunchGate(() => true)
  })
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
  return { current, store, automation, run, endTurn }
}

it('withdraws the queued prompt once the chat host is installed after the delete', async () => {
  const { current, controller, automation, endTurn } = await queuedRun()

  await controller.delete(automation.id)
  setStructuredAgentSessionHost(current.host)
  await eventually(async () => expect(await current.drafts()).toEqual([]))
  await endTurn()
  // The idle chat takes the next message at once: a run prompt still queued would have gone first.
  await current.send('next owner message', 'queue-if-active').result
  await eventually(() => expect(current.dispatch).toHaveBeenCalledTimes(2))
  const texts = current.dispatch.mock.calls.map(([call]) =>
    call.body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n')
  )
  expect(texts[1]).toBe('next owner message')
  expect(texts.join('\n')).not.toContain('Deleted reminder')
})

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

it('settles the group room turn of a withdrawn prompt as not started', async () => {
  const notifyBotGroupsChanged = vi.fn()
  const { groups, store } = setup({
    bots: { enabled: () => true, list: () => [bot] },
    ensureStructuredAgentSessionHost: async () => {},
    notifyBotGroupsChanged
  })
  const sessionId = 'bot-group-member-release'
  store.put({ ...groupRoom(), members: [{ botId: bot.id, sessionId }] })
  const { current, controller, automation } = await queuedRun(
    { bot: { botId: bot.id, runsIn: 'chat', chat: { sessionId }, resultsTo: 'chat' } },
    { groups, sessionId }
  )
  controller.promptsWithdrawn = settlesWithdrawnGroupTurns(groups.runtime)
  const roomTurn = () => store.roomMessages('release', undefined, 1)[0]!.turns[0]!
  expect(roomTurn().error).toBeUndefined()
  notifyBotGroupsChanged.mockClear()

  await controller.delete(automation.id)

  await eventually(() =>
    expect(roomTurn()).toMatchObject({ failure: { code: 'groupTurnInactive' } })
  )
  expect(await current.drafts()).toEqual([])
  expect(notifyBotGroupsChanged).toHaveBeenCalledWith(['release'])
})

it.each([
  { prompt: 'queued', ending: 'cancelled', cancelled: 1 },
  { prompt: 'sent', ending: 'event', cancelled: 0 }
])('records a deleted wait whose prompt is $prompt as $ending', async (wait) => {
  const { current, controller, automation, endTurn } = await queuedRun({
    ...EVENT_ONLY_SCHEDULE,
    on: [{ id: 'ci', source: 'github', event: 'ci_finished', subject: CI_FINISHED.subject }],
    once: {}
  })
  if (wait.prompt === 'sent') {
    await endTurn()
    await eventually(() => expect(current.dispatch).toHaveBeenCalledTimes(2))
  }
  await current.quitRestartHostProcess()
  const waitEnded = vi.fn(async () => {})
  const updateBot = vi.fn(async () => {})

  await deleteAutomationRecordingCancelledWait(
    {
      showAutomation: (id) => controller.show(id),
      listAutomationRuns: (id) => controller.listRuns(id),
      deleteAutomation: (id) => controller.delete(id),
      bots: { update: updateBot },
      botItems: { waitEnded },
      openAgentSessionRecordStore: async () => current.host.deps.store,
      inAutomationLane: (_id, operation) => operation()
    },
    automation.id,
    undefined
  )

  expect(waitEnded).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ ending: expect.objectContaining({ kind: wait.ending }) })
  )
  expect(updateBot).toHaveBeenCalledTimes(wait.cancelled)
  expect(current.host.hasSession(bot.chatSessionId!)).toBe(false)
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
    const run = store.createAutomationRun(automation, at, 'scheduled')
    store.updateAutomationRun({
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

  await new RuntimeAutomationController(store, NO_LOOKUPS).delete(automation.id)

  await eventually(async () =>
    expect(await current.drafts()).toEqual([
      expect.objectContaining({ messageId: edited!.messageId })
    ])
  )
})

it("withdraws a final run's reused-chat queued prompt and keeps a person's queued message", async () => {
  const { current, store, automation, run, endTurn } = await queueReusedPrompt()
  const automationMessageId = automationRunOperationId(run, 'reuse-send')
  await eventually(async () =>
    expect(await current.drafts()).toEqual([
      expect.objectContaining({ messageId: automationMessageId, state: 'waiting' })
    ])
  )

  const manual = current.send('owner follow-up', 'queue-if-active')
  await manual.result
  await eventually(async () =>
    expect(await current.drafts()).toEqual([
      expect.objectContaining({ messageId: automationMessageId, state: 'waiting' }),
      expect.objectContaining({ messageId: manual.id, state: 'waiting' })
    ])
  )

  await cancelAutomationRun(new AutomationService(store), automation.id, run.id)
  expect(
    store.listAutomationRuns(automation.id).find((entry) => entry.id === run.id)
  ).toMatchObject({
    status: 'dispatch_failed',
    errorCode: 'runCancelled'
  })

  await new RuntimeAutomationController(store, NO_LOOKUPS).delete(automation.id)
  await eventually(async () =>
    expect(await current.drafts()).toEqual([
      expect.objectContaining({ messageId: manual.id, state: 'waiting' })
    ])
  )

  await endTurn()
  await eventually(() => expect(current.dispatch).toHaveBeenCalledTimes(2))
  const texts = current.dispatch.mock.calls.map(([call]) =>
    call.body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n')
  )
  expect(texts[1]).toBe('owner follow-up')
  expect(texts.join('\n')).not.toContain(automation.prompt)
})
