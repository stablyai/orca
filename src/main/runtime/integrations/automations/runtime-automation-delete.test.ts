// A deleted automation's prompt still waiting behind its bot's running turn never runs once that
// chat goes idle (#76291), whether its chat is open, unopened since a restart, or has no host yet. A
// prompt a person has since edited is theirs, and stays.
import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { closeTestStores, testState } from '../../../persistence/persistence-test-harness'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Automation, AutomationCreateInput } from '#shared/automations/automation-definition'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import { AutomationService } from '../../../automations/automation-service'
import type { AutomationBotRunTarget } from '../../../automations/bot-run-target'
import { createAutomationLaunchGate } from '../../../automations/launch/automation-launch-gate'
import { automationRunOperationId } from '../../../automations/launch/automation-run-operation'
import { reuseAutomationChat } from '../../../automations/launch/automation-chat-session-reuse'
import { cancelAutomationRun } from '../../../automations/run-history/automation-run-cancel'
import { createBotAutomationDispatcher } from '../../../automations/bot-automation-launch'
import { botAutomationSessions } from '../../../bots/runs/bot-automation-sessions'
import { botChatSessions } from '../../../bots/chats/bot-chat-session'
import { sendBotGroupAutomationRun } from '../../../bots/groups/bot-group-automation-run'
import type { BotGroupRuntime } from '../../../bots/groups/bot-group-runtime'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { RuntimeAutomationController } from './runtime-automation-controller'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { agentSessionSendBodyFingerprint } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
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
  const controller = new RuntimeAutomationController(store, NO_LOOKUPS)
  const dispatcher = createBotAutomationDispatcher(
    sessions,
    {
      // The run waits on its turn as a real watch does; the queue decides whether it ever runs.
      watch: async () => ({ next: () => new Promise(() => {}), dispose: () => {} }),
      deliver: vi.fn(),
      couldNotStart: vi.fn()
    },
    undefined,
    () => BOT_WORK_CHOICE_DEFAULTS,
    (...admitted) => controller.withdrawFailedStarts(...admitted)
  )
  const service = new AutomationService(store, { botDispatcher: dispatcher })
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

  await service.markDispatchResult({
    runId: run.id,
    status: 'dispatch_failed',
    error: 'timed out',
    retryableStartFailure: true
  })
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
  const launchRetry = (owner: Automation, retry: AutomationRun, stillWaiting = () => true) => {
    setStructuredAgentSessionHost(current.host)
    const target: AutomationBotRunTarget = {
      ok: true,
      cwd: '/agent-home',
      bot,
      workspaceId: 'f1',
      runsIn: 'chat'
    }
    return dispatcher({
      automation: owner,
      run: retry,
      target,
      gate: createAutomationLaunchGate(stillWaiting)
    })
  }
  return { current, controller, automation, endTurn, launchRetry, run }
}

const messageOf = (run: AutomationRun) => automationRunOperationId(run, 'run-message')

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

it('runs the prompt once when a retry follows a failed start, though the turn ends as it is sent', async () => {
  const { current, controller, automation, endTurn, launchRetry, run } = await queuedRun()
  const withdraw = controller.withdrawFailedStarts.bind(controller)
  // The queue is checked right behind the retry's send, with the failed start's copy first in it.
  vi.spyOn(controller, 'withdrawFailedStarts').mockImplementation(async (...admitted) => {
    await endTurn()
    await withdraw(...admitted)
  })
  const retry = { ...run, id: 'retry', createdAt: run.createdAt + 1 }

  await launchRetry(automation, retry)

  await eventually(async () => expect(await current.drafts()).toEqual([]))
  const page = await current.host.history({ sessionId: bot.chatSessionId!, direction: 'tail' })
  const sent = page.ok ? page.page.items.map(({ body }) => body) : []
  expect(
    sent.flatMap((body) => (body.kind === 'message' ? body.automationRun?.runId : []) ?? [])
  ).toEqual(['retry'])
})

it("keeps a failed start's queued prompt when its retry ends before a chat took it", async () => {
  const { current, automation, launchRetry, run } = await queuedRun()

  await expect(launchRetry(automation, { ...run, id: 'retry' }, () => false)).rejects.toThrow(
    'already failed to start'
  )

  expect(await current.drafts()).toEqual([{ messageId: messageOf(run), state: 'waiting' }])
})

it('keeps the queued prompt of another event from the same second', async () => {
  const { current, automation, launchRetry, run } = await queuedRun({
    on: [{ id: 'ci', source: 'github', event: 'ci_finished', subject: 'stablyai/orca#1' }]
  })
  const second = { ...run, id: 'second', event: { ...CI_FINISHED, key: 'ci-2' } }

  await launchRetry(automation, second)

  expect(await current.drafts()).toEqual([
    { messageId: messageOf(run), state: 'waiting' },
    { messageId: messageOf(second), state: 'waiting' }
  ])
})

it("withdraws an earlier failed start's queued prompt when the owner runs the automation manually", async () => {
  const { current, automation, endTurn, launchRetry, run } = await queuedRun()
  const manual = {
    ...run,
    id: 'manual-rerun',
    trigger: 'manual' as const,
    createdAt: run.createdAt + 1,
    scheduledFor: run.scheduledFor + 60_000
  }

  await launchRetry(automation, manual)
  await endTurn()

  await eventually(async () => expect(await current.drafts()).toEqual([]))
  const page = await current.host.history({ sessionId: bot.chatSessionId!, direction: 'tail' })
  const sent = page.ok ? page.page.items.map(({ body }) => body) : []
  expect(
    sent.flatMap((body) => (body.kind === 'message' ? body.automationRun?.runId : []) ?? [])
  ).toEqual(['manual-rerun'])
})

it("withdraws a reused chat's queued prompt, but not one a person has since edited", async () => {
  const { current } = await busyChat()
  const chatId = bot.chatSessionId!
  setStructuredAgentSessionHost(current.host)
  const { store, automation } = await storeWith({ agentId: 'codex', reuseSession: true })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reuse only opens the chat store and host.
  const runtime = {
    parts: {
      host: {
        openAgentSessionRecordStore: async () => current.store
      },
      chatHost: { ensureStructuredAgentSessionHost: async () => {} },
      chats: {
        chatTabPersonOf: () => undefined,
        publishStructuredAgentSessionTab: async () => {}
      }
    }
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
  const queue = async (at: number) => {
    const run = launched(at)
    await reuseAutomationChat(runtime, {
      automation,
      run,
      target: { ok: true, cwd: '/repo', repo: store.getRepos()[0]! },
      runs: store.listAutomationRuns(automation.id),
      gate: createAutomationLaunchGate(() => true)
    })
    return run.id
  }
  await queue(2)
  await queue(3)
  const cancelled = await queue(4)
  await cancelAutomationRun(new AutomationService(store), automation.id, cancelled)
  const page = await current.host.history({ sessionId: chatId, direction: 'tail' })
  const queued = page.ok ? (page.page.queuedMessages ?? []) : []
  expect(queued).toHaveLength(3)
  const [edited] = queued
  const fields = {
    messageId: edited!.messageId,
    expectedBodyFingerprint: agentSessionSendBodyFingerprint(chatId, edited!.body),
    text: 'What I want instead'
  }
  expect(
    await current.host.queued.queuedMessageUpdate(QUEUED_RIG_CALLER, {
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
