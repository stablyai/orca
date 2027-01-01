import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { afterEach, describe, expect, it } from 'vitest'
import { createAutomationLaunchGate } from './launch/automation-launch-gate'
import type { Automation, AutomationBotTarget } from '#shared/automations/automation-definition'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AutomationRunMessage } from '#shared/automations/automation-run-message'
import type { BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import { automationHomeOf, type BotHomeOf } from '#shared/bots/chats/bot-home-of'
import type { BotAccountShare } from '#shared/bots/sharing/bot-team-shares'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { withCallerHome } from '../runtime/rpc/methods/automations/runs-in-caller-chat'
import type { BotRunFields } from '../bots/runs/bot-run-message-body'
import { readBotActingTurn } from '../bots/access/bot-request-asker'
import { makeTestBot } from '../bots/core/bot.test-fixture'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import {
  createBotAutomationDispatcher,
  type BotAutomationSessions,
  type BotRunThreads
} from './bot-automation-launch'
import type { LinkableChat } from '../external-conversations/external-conversation-chat-delivery'
import type { ConversationKey } from '../external-conversations/external-conversation-types'

const ALICE_ID = 'acct-alice'
const alice: BotRequestAsker = {
  kind: 'person',
  source: 'orca',
  userId: ALICE_ID,
  name: 'Alice',
  workspaceId: null,
  role: 'member'
}
const OWNER: BotRequestAsker[] = [{ kind: 'owner' }]
const aliceShare: BotAccountShare = {
  kind: 'account',
  shareId: 'share-alice',
  accountId: ALICE_ID,
  name: 'Alice',
  email: 'alice@example.com',
  addedAt: 1,
  acceptedAt: 2
}
const bot = makeTestBot({ chatSessionId: 'owner-home', shares: [aliceShare] })
const personName = (accountId: string) => (accountId === ALICE_ID ? 'Alice' : null)

// Chats of the agent: whom each acts for, as Orca recorded it.
const ACTS_FOR: Record<string, BotRequestAsker[]> = {
  'alice-chat': [alice],
  'owner-chat': OWNER
}
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stamping reads only this record.
const db = {
  botConversationActsFor: {
    listBotConversationActsFor: (roots: readonly string[]) =>
      new Map(
        roots.flatMap((root) => (ACTS_FOR[root] ? [[root, { actsFor: ACTS_FOR[root] }]] : []))
      )
  }
} as unknown as OrchestrationDb
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stamping reads the agent list and these records.
const runtime = {
  parts: {
    bots: {
      records: { list: () => [bot], shareRoles: { readable: () => true, teamOf: () => undefined } }
    },
    orchestration: {
      getOrchestrationDb: () => db,
      getExistingOrchestrationDb: () => db
    },
    commands: {
      automations: {
        listRuns: () => [],
        show: () => {
          throw new Error('gone')
        }
      }
    }
  }
} as unknown as OrcaRuntimeService

function installBotChats(): void {
  const home = folderWorkspaceKey(bot.folderWorkspaceId)
  const records = ['alice-chat', 'owner-chat'].map((sessionId) => ({
    sessionId,
    location: { workspaceId: home }
  }))
  const host = {
    deps: {
      store: {
        getConversation: (id: string) => records.find((record) => record.sessionId === id),
        listConversations: () => records
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stamping reads only where a chat lives.
  setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
}

const TARGET = (runsIn: AutomationBotTarget['runsIn']): AutomationBotTarget => ({
  botId: bot.id,
  runsIn,
  resultsTo: 'chat'
})

/** What the dispatcher sent where, for one automation's run. */
async function launch(
  target: AutomationBotTarget,
  overrides?: {
    automation?: Partial<Automation>
    run?: Partial<AutomationRun>
    threads?: BotRunThreads
  }
) {
  const sent: {
    actsFor?: BotRequestAsker[]
    home?: BotHomeOf
    run?: BotRunFields
    text?: string
    notStarted?: BotRequestAsker[]
  } = {}
  const send = { sessionId: 's-1', clientMessageId: 'm-1', fingerprint: 'f' }
  const sessions: BotAutomationSessions = {
    startConversation: async (_bot, input) => {
      sent.actsFor = [...input.actsFor.actsFor]
      sent.run = input.run
      sent.text = input.text
      return send
    },
    sendToBotChat: async () => send,
    sendToSession: async () => send,
    release: async () => {},
    sendToChat: async (_bot, home, text, run) => {
      sent.home = home
      sent.run = run
      sent.text = text
      return send
    },
    homeOf: (_bot, saved) => (saved ? automationHomeOf(saved, () => 'owner') : 'owner')
  }
  const dispatch = createBotAutomationDispatcher(
    sessions,
    {
      watch: async () => ({ next: () => new Promise(() => {}), dispose: () => {} }),
      deliver: async () => ({ status: 'completed', outputSnapshot: null }),
      couldNotStart: () => {}
    },
    overrides?.threads,
    () => BOT_WORK_CHOICE_DEFAULTS
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test run reads only these fields.
  const automation = {
    id: 'a-1',
    name: 'Morning check',
    prompt: 'Check the build.',
    enabled: true,
    bot: target,
    ...overrides?.automation
  } as Automation
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test run reads only these fields.
  const run = {
    id: 'r-1',
    trigger: 'manual',
    title: 'Morning check',
    ...overrides?.run
  } as AutomationRun
  await dispatch({
    automation,
    run,
    target: { ok: true, cwd: '/', bot, workspaceId: 'w1', runsIn: target.runsIn },
    gate: createAutomationLaunchGate(() => true)
  })
  return sent
}

function runMessage(run: AutomationRunMessage, itemId = 'm1'): AgentJournalRenderItem {
  return {
    itemId,
    revision: 1,
    sequence: 1,
    observedAt: 1,
    body: {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'Check the build.' }],
      memorySource: 'automation',
      origin: 'automation-run',
      automationRun: run
    }
  }
}

const lookups = (conversationActsFor: readonly BotRequestAsker[]) => ({
  requestIdsOf: () => [],
  botRequestActsFor: () => null,
  conversationActsFor,
  conversationWorkspaceId: null,
  personName
})

describe('a teammate’s automation acts for the teammate', () => {
  afterEach(() => setStructuredAgentSessionHost(null))

  it('is stamped with the teammate made in their chat, whatever it runs in; the owner’s is not', async () => {
    installBotChats()
    for (const runsIn of ['new', 'chat'] as const) {
      expect((await withCallerHome(runtime, 'alice-chat', TARGET(runsIn))).home).toBe(ALICE_ID)
      expect(await withCallerHome(runtime, 'owner-chat', TARGET(runsIn))).toEqual(TARGET(runsIn))
    }
    expect(await withCallerHome(runtime, undefined, TARGET('new'))).toEqual(TARGET('new'))
  })

  it('opens its new conversation for the teammate, and that turn acts for them alone', async () => {
    const sent = await launch({ ...TARGET('new'), home: ALICE_ID })
    expect(sent.actsFor).toEqual([alice])
    const message = sent.run!.automationRun!
    expect(message.home).toBe(ALICE_ID)
    expect(readBotActingTurn([runMessage(message)], lookups(sent.actsFor!)).askers).toEqual([alice])
  })
})

describe('Slack thread automation adoption propagates validated slackPlace', () => {
  const opaqueConv = { source: 'slack' as const, externalId: 'trigger:abc123deadbeef' }
  const slackEvent = (extra: Partial<NonNullable<AutomationRun['event']>> = {}) => ({
    triggerId: 'tr-1',
    source: 'slack' as const,
    event: 'message' as const,
    key: 'T9:C9:1999999999.000999',
    subject: 'T1:C1:1800000000.000100',
    occurredAt: 1,
    conversation: opaqueConv,
    ...extra
  })

  it('carries slackPlace from event.subject on actual adoption (including reactions), never event.key, post-only, replay or another owner', async () => {
    const adopted: { key: ConversationKey; chat: LinkableChat }[] = []
    const threads: BotRunThreads = {
      adopt: (key, chat) => {
        adopted.push({ key, chat })
        return true
      }
    }
    const target: AutomationBotTarget = { botId: bot.id, runsIn: 'new', resultsTo: 'thread' }
    const place = { teamId: 'T1', channelId: 'C1', threadTs: '1800000000.000100' }

    await launch(target, {
      run: { trigger: 'event', event: slackEvent({ account: 'user-a' }) },
      threads
    })
    expect(adopted[0]!.chat.account).toBe('user-a')
    await launch(target, {
      run: {
        trigger: 'event',
        event: slackEvent({ event: 'reaction', key: 'reaction:T9:C9:1999999999.000999:eyes:U1' })
      },
      threads
    })
    expect(adopted.map((entry) => entry.chat.slackPlace)).toEqual([place, place])

    // Missing/invalid event.subject never falls back to event.key.
    adopted.length = 0
    await launch(target, {
      run: { trigger: 'event', event: slackEvent({ subject: undefined }) },
      threads
    })
    expect(adopted.map((entry) => entry.chat.slackPlace)).toEqual([undefined])

    // Manual replay, post-only (runsIn: 'chat'), and existing thread owner never adopt.
    adopted.length = 0
    await launch(target, { run: { trigger: 'manual', event: slackEvent() }, threads })
    await launch(
      { botId: bot.id, runsIn: 'chat', resultsTo: 'thread' },
      { run: { trigger: 'event', event: slackEvent() }, threads }
    )
    const ownerConv = { source: 'slack' as const, externalId: 'T1:C1:1800000000.000100:U0BOT' }
    await launch(target, {
      run: {
        trigger: 'event',
        event: slackEvent({ threadOwner: { conversation: ownerConv, actsFor: null } })
      },
      threads: {
        ...threads,
        ownerChat: async () => ({ worktreeId: 'w1', sessionId: 'owner-s', agent: 'claude' })
      }
    })
    expect(adopted).toEqual([])
  })
})

describe('bot automation permission ceiling on existing-chat destinations', () => {
  it('propagates explicitPermissionMode to existing-chat destinations and enforces safe permission before delivery', async () => {
    const receivedPermissions: {
      method: string
      explicitPermissionMode?: string
    }[] = []
    const send = { sessionId: 'side-chat', clientMessageId: 'm-1', fingerprint: 'f' }
    const sessions: BotAutomationSessions = {
      startConversation: async () => send,
      sendToBotChat: async (_bot, _chatId, _text, _run, _homeIfGone, permission) => {
        receivedPermissions.push({ method: 'sendToBotChat', ...permission })
        return send
      },
      sendToSession: async (_bot, _sessionId, _text, _run, permission) => {
        receivedPermissions.push({ method: 'sendToSession', ...permission })
        return send
      },
      release: async () => {},
      sendToChat: async (_bot, _home, _text, _run, permission) => {
        receivedPermissions.push({ method: 'sendToChat', ...permission })
        return send
      },
      homeOf: (_bot, saved) => (saved ? automationHomeOf(saved, () => 'owner') : 'owner')
    }
    const dispatch = createBotAutomationDispatcher(
      sessions,
      {
        watch: async () => ({ next: () => new Promise(() => {}), dispose: () => {} }),
        deliver: async () => ({ status: 'completed', outputSnapshot: null }),
        couldNotStart: () => {}
      },
      undefined,
      () => BOT_WORK_CHOICE_DEFAULTS
    )
    const sideChatTarget: AutomationBotTarget = {
      botId: bot.id,
      runsIn: 'chat',
      chat: { sessionId: 'side-chat' },
      resultsTo: 'chat'
    }
    const externalAutomation: Automation = {
      id: 'a-ext',
      name: 'Webhook side chat',
      prompt: 'Process webhook',
      agentId: 'claude',
      projectId: '',
      executionTargetType: 'local',
      executionTargetId: 'local',
      schedulerOwner: 'local_host_service',
      workspaceMode: 'existing',
      workspaceId: 'w1',
      baseBranch: null,
      timezone: 'UTC',
      rrule: 'FREQ=DAILY',
      dtstart: 1,
      enabled: true,
      nextRunAt: 1,
      missedRunPolicy: 'run_once_within_grace',
      missedRunGraceMinutes: 720,
      createdAt: 1,
      updatedAt: 1,
      bot: sideChatTarget,
      on: [{ id: 'webhook:h1', source: 'webhook', event: 'call', rev: 1 }],
      agentArgs: '--permission-mode default',
      launchPreferences: { permissionMode: 'full-access' }
    }
    const run: AutomationRun = {
      id: 'r-ext',
      automationId: 'a-ext',
      trigger: 'event',
      title: 'Webhook side chat',
      status: 'dispatching',
      scheduledFor: 1,
      createdAt: 1,
      workspaceId: 'w1',
      sessionKind: 'chat',
      chatSessionId: 'side-chat',
      terminalSessionId: null,
      outputSnapshot: null,
      usage: null,
      error: null,
      startedAt: null,
      dispatchedAt: null
    }
    await dispatch({
      automation: externalAutomation,
      run,
      target: { ok: true, cwd: '/', bot, workspaceId: 'w1', runsIn: 'chat' },
      gate: createAutomationLaunchGate(() => true)
    })

    // Argument-only permission choice (no launchPreferences) is also forwarded by dispatch.
    await dispatch({
      automation: {
        ...externalAutomation,
        id: 'a-arg-only',
        launchPreferences: undefined,
        agentArgs: '--permission-mode default'
      },
      run: { ...run, id: 'r-arg-only', automationId: 'a-arg-only' },
      target: { ok: true, cwd: '/', bot, workspaceId: 'w1', runsIn: 'chat' },
      gate: createAutomationLaunchGate(() => true)
    })

    expect(receivedPermissions).toEqual([
      {
        method: 'sendToBotChat',
        explicitPermissionMode: 'ask'
      },
      {
        method: 'sendToBotChat',
        explicitPermissionMode: 'ask'
      }
    ])

    // Verify botAutomationSessions enforces safe chat permission before delivering into side chats and Home chats, and aborts on failure.
    const { botAutomationSessions } = await import('../bots/runs/bot-automation-sessions')
    const order: string[] = []
    const wrapped = botAutomationSessions({
      chats: {
        sendToChat: async (_botId, _of, _text, _from, _run, beforeDeliver) => {
          await beforeDeliver?.('home-chat')
          order.push('sendToChat')
          return {
            sessionId: 'home-chat',
            outcome: {
              kind: 'sent' as const,
              clientMessageId: 'm-1',
              commandFingerprint: 'f',
              submission: undefined
            },
            fingerprint: 'f'
          }
        },
        sendToSession: async () => {
          order.push('sendToSession')
          return {
            sessionId: 'side-chat',
            outcome: {
              kind: 'sent' as const,
              clientMessageId: 'm-1',
              commandFingerprint: 'f',
              submission: undefined
            },
            fingerprint: 'f'
          }
        }
      },
      chatTakingMail: async () => ({ sessionId: 'side-chat' }),
      startSession: async () => {},
      homeOf: () => 'owner',
      sendToGroupRoom: async () => send,
      ensureSafeChatPermission: async (_b, sessionId) => {
        order.push(`enforce:${sessionId}`)
      }
    })
    await wrapped.sendToBotChat(bot, 'side-chat', 'hello', undefined, undefined, {})
    await wrapped.sendToChat(bot, 'owner', 'hello home', undefined, {})
    expect(order).toEqual(['enforce:side-chat', 'sendToSession', 'enforce:home-chat', 'sendToChat'])

    const refusedOrder: string[] = []
    const failing = botAutomationSessions({
      chats: {
        sendToChat: async (_botId, _of, _text, _from, _run, beforeDeliver) => {
          await beforeDeliver?.('home-chat')
          refusedOrder.push('sendToChat')
          return {
            sessionId: 'home-chat',
            outcome: {
              kind: 'sent' as const,
              clientMessageId: 'm-1',
              commandFingerprint: 'f',
              submission: undefined
            },
            fingerprint: 'f'
          }
        },
        sendToSession: async () => {
          refusedOrder.push('sendToSession')
          return {
            sessionId: 'side-chat',
            outcome: {
              kind: 'sent' as const,
              clientMessageId: 'm-1',
              commandFingerprint: 'f',
              submission: undefined
            },
            fingerprint: 'f'
          }
        }
      },
      chatTakingMail: async (_b, chatId) =>
        chatId === 'gone-chat' ? null : { sessionId: 'side-chat' },
      startSession: async () => {},
      homeOf: () => 'owner',
      sendToGroupRoom: async () => send,
      ensureSafeChatPermission: async () => {
        throw new Error('cannot enforce Ask')
      }
    })
    await expect(
      failing.sendToBotChat(bot, 'side-chat', 'hello', undefined, undefined, {})
    ).rejects.toThrow('cannot enforce Ask')
    await expect(failing.sendToChat(bot, 'owner', 'hello home', undefined, {})).rejects.toThrow(
      'cannot enforce Ask'
    )
    await expect(
      failing.sendToBotChat(bot, 'gone-chat', 'hello fallback', undefined, 'owner', {})
    ).rejects.toThrow('cannot enforce Ask')
    expect(refusedOrder).toEqual([])
  })

  it('enforces bot ceiling on existing Full-access chats via host.mutations.setOption without silently downgrading pre-existing Full-access bots', async () => {
    const { enforceExistingChatAutomationPermission } =
      await import('../bots/runs/bot-automation-chat-permission')
    const setOptionCalls: { key: string; value: string; sessionId: string }[] = []
    let setOptionOk = true
    let readOnly = false
    let chatProvider = 'claude'
    const fakeHost = {
      deps: {
        store: {
          get readOnly() {
            return readOnly
          },
          deletedChats: { hasSession: () => false },
          isSessionUnreadable: () => false,
          getRecord: (id: string) =>
            id === 'side-chat'
              ? {
                  sessionId: 'side-chat',
                  provider: chatProvider,
                  permissionMode: 'full-access',
                  lease: { runtimeFence: 1 }
                }
              : null
        }
      },
      mutations: {
        setOption: async (
          _caller: { callerKey: string },
          params: { envelope: { sessionId: string }; key: string; value: string }
        ) => {
          setOptionCalls.push({
            sessionId: params.envelope.sessionId,
            key: params.key,
            value: params.value
          })
          return { ok: setOptionOk }
        }
      }
    }
    const override = {
      host: async () => fakeHost,
      getSettings: () => ({
        agentPermissionDefault: 'full-access' as const,
        customAcpAgents: [
          {
            id: 'custom-acp',
            name: 'Custom ACP',
            command: 'custom-acp',
            args: [],
            permissionModes: { ask: 'ask', 'full-access': 'yolo' }
          }
        ]
      })
    }
    const askBot = makeTestBot({ id: 'bot-1', agent: 'claude', permissionMode: 'ask' })
    const legacyFullAccessBot = makeTestBot({
      id: 'bot-2',
      agent: 'claude',
      permissionMode: 'full-access',
      google: true
    })

    // Ask bot targeting an existing Full-access side chat switches it to ask (even when automation saved full-access).
    await enforceExistingChatAutomationPermission(
      null,
      askBot,
      'side-chat',
      { explicitPermissionMode: 'full-access' },
      override
    )
    expect(setOptionCalls).toEqual([
      { sessionId: 'side-chat', key: 'permissionMode', value: 'ask' }
    ])

    // Refuses delivery when setOption fails or store is read-only.
    setOptionOk = false
    await expect(
      enforceExistingChatAutomationPermission(null, askBot, 'side-chat', {}, override)
    ).rejects.toThrow(/permission/)
    setOptionOk = true
    readOnly = true
    await expect(
      enforceExistingChatAutomationPermission(null, askBot, 'side-chat', {}, override)
    ).rejects.toThrow(/permission/)
    readOnly = false

    // Pre-existing legacy Full-access bot (allowExternalFullAccess undefined) does NOT silently switch existing chats.
    setOptionCalls.length = 0
    await enforceExistingChatAutomationPermission(
      null,
      legacyFullAccessBot,
      'side-chat',
      {},
      override
    )
    expect(setOptionCalls).toEqual([])

    // Full-access bot with automation narrowed to ask switches an existing Full-access chat to ask.
    await enforceExistingChatAutomationPermission(
      null,
      legacyFullAccessBot,
      'side-chat',
      { explicitPermissionMode: 'ask' },
      override
    )
    expect(setOptionCalls).toEqual([
      { sessionId: 'side-chat', key: 'permissionMode', value: 'ask' }
    ])

    // Custom ACP bot on ask targeting a Full-access custom ACP side chat enforces ask.
    setOptionCalls.length = 0
    chatProvider = 'custom-acp'
    const customAskBot = makeTestBot({ id: 'bot-3', agent: 'custom-acp', permissionMode: 'ask' })
    await enforceExistingChatAutomationPermission(null, customAskBot, 'side-chat', {}, override)
    expect(setOptionCalls).toEqual([
      { sessionId: 'side-chat', key: 'permissionMode', value: 'ask' }
    ])

    // Queued delivery re-enforces permission before dispatch: deliver invokes beforeDispatch inside
    // beforeRun, and requiredQueuedAutomationPermission detects when a chat widened while queued.
    const { deliver } = await import('../bots/chats/bot-chat-delivery')
    const { requiredAutomationChatPermissionMode } =
      await import('../bots/runs/bot-automation-chat-permission')
    let chatPerm = 'ask'
    const dispatchLog: string[] = []
    await deliver(
      {
        deps: {
          store: {
            requireWritableRecord: () => ({ lease: { runtimeFence: 1 } })
          }
        }
      },
      {
        send: async (_caller, params) => {
          chatPerm = 'full-access'
          await params.beforeRun?.()
          dispatchLog.push(`sent:${chatPerm}`)
          return {
            ok: true,
            replayed: false,
            fence: 1,
            cursor: { epoch: 'e1', sequence: 1 },
            value: {
              clientMessageId: 'm-q',
              queued: { messageId: 'm-q', position: 0, state: 'waiting' }
            }
          }
        },
        waitForSendSettlement: async () => undefined
      },
      askBot.id,
      'side-chat',
      'queued run',
      undefined,
      {
        messageId: 'm-q',
        beforeDispatch: async () => {
          dispatchLog.push(`recheck:${chatPerm}`)
          chatPerm = 'ask'
        }
      }
    )
    expect(dispatchLog).toEqual(['recheck:full-access', 'sent:ask'])

    const autoRunBody = {
      kind: 'message' as const,
      role: 'user' as const,
      blocks: [{ type: 'text' as const, text: 'run' }],
      origin: 'automation-run' as const,
      automationRun: {
        runId: 'r1',
        automation: { id: 'a1', name: 'Watch' },
        trigger: 'event' as const,
        instructionsLength: 3
      }
    }
    expect(
      requiredAutomationChatPermissionMode(
        {
          getSettings: () => ({ agentPermissionDefault: 'full-access' }),
          listBots: () => [askBot],
          listAutomations: () => [],
          getRecord: () => ({ provider: 'claude', permissionMode: 'full-access' })
        },
        'side-chat',
        autoRunBody,
        askBot.id
      )
    ).toEqual({ botId: askBot.id, mode: 'ask' })
    expect(
      requiredAutomationChatPermissionMode(
        {
          getSettings: () => ({ agentPermissionDefault: 'full-access' }),
          listBots: () => [askBot],
          listAutomations: () => [],
          getRecord: () => ({ provider: 'pi', permissionMode: 'full-access' })
        },
        'side-chat',
        autoRunBody,
        askBot.id
      )
    ).toEqual({ botId: askBot.id, mode: 'unsupported' })
    expect(
      requiredAutomationChatPermissionMode(
        {
          getSettings: () => ({ agentPermissionDefault: 'full-access' }),
          listBots: () => [legacyFullAccessBot],
          listAutomations: () => [],
          getRecord: () => ({ provider: 'claude', permissionMode: 'full-access' })
        },
        'side-chat',
        autoRunBody,
        legacyFullAccessBot.id
      )
    ).toBeNull()
  })
})
