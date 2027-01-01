import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { describe, expect, it } from 'vitest'
import { createAutomationLaunchGate } from './launch/automation-launch-gate'
import type { Automation, AutomationBotTarget } from '#shared/automations/automation-definition'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import type { BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import { automationHomeOf } from '#shared/bots/chats/bot-home-of'
import { makeTestBot } from '../bots/core/bot.test-fixture'
import { createBotAutomationDispatcher, type BotAutomationSessions } from './bot-automation-launch'

const OWNER: BotRequestAsker[] = [{ kind: 'owner' }]
const bot = makeTestBot({ chatSessionId: 'owner-home' })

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

  it('preserves ceiling context on deleted queued automation runs and fails closed when bot cannot be resolved (CWE-863)', async () => {
    const { captureAutomationRunMessage } = await import('./automation-run-message-capture')
    const { readAutomationRunMessage } = await import('#shared/automations/automation-run-message')
    const { requiredAutomationChatPermissionMode } =
      await import('../bots/runs/bot-automation-chat-permission')

    const askBot = makeTestBot({ id: 'bot-ask-del', agent: 'claude', permissionMode: 'ask' })
    const fullBot = makeTestBot({
      id: 'bot-full-del',
      agent: 'claude',
      permissionMode: 'full-access'
    })
    const crossCodexBot = makeTestBot({ id: 'bot-cross-del', agent: 'codex' })
    const { permissionMode: _unpinned, ...unpinnedCrossCodex } = crossCodexBot

    const captured = captureAutomationRunMessage(
      {
        id: 'wait-auto-1',
        name: 'One-shot wait',
        prompt: 'Check status',
        enabled: true,
        nextRunAt: 0,
        updatedAt: 1,
        dtstart: 1,
        rrule: 'FREQ=DAILY',
        workspaceId: null,
        bot: { botId: fullBot.id, runsIn: 'chat', resultsTo: 'chat' }
      },
      { id: 'run-wait-1', trigger: 'manual', scheduledFor: 1 },
      'Check status',
      null,
      {
        botId: fullBot.id,
        explicitPermissionMode: 'ask',
        ceilingAgent: 'claude'
      }
    )
    expect(captured?.botId).toBe(fullBot.id)
    expect(captured?.explicitPermissionMode).toBe('ask')
    expect(captured?.ceilingAgent).toBe('claude')
    const roundTripped = readAutomationRunMessage(captured)
    expect(roundTripped?.botId).toBe(fullBot.id)
    expect(roundTripped?.explicitPermissionMode).toBe('ask')
    expect(roundTripped?.ceilingAgent).toBe('claude')

    // After the wait/automation record is deleted (listAutomations empty, NO fallbackBotId passed):
    // 1. Owning ask bot is resolved from carried automationRun.botId and narrows full-access chat to ask.
    const deletedAskBody = {
      origin: 'automation-run' as const,
      automationRun: {
        runId: 'r-del-1',
        automation: { id: 'wait-gone-1', name: 'Wait' },
        botId: askBot.id,
        trigger: 'manual' as const,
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
        deletedAskBody
      )
    ).toEqual({ botId: askBot.id, mode: 'ask' })

    // 2. Narrower explicitPermissionMode carried on the queued run is preserved after automation deletion.
    const deletedNarrowBody = {
      origin: 'automation-run' as const,
      automationRun: {
        runId: 'r-del-2',
        automation: { id: 'wait-gone-2', name: 'Wait' },
        botId: fullBot.id,
        explicitPermissionMode: 'ask' as const,
        trigger: 'manual' as const,
        instructionsLength: 3
      }
    }
    expect(
      requiredAutomationChatPermissionMode(
        {
          getSettings: () => ({ agentPermissionDefault: 'full-access' }),
          listBots: () => [fullBot],
          listAutomations: () => [],
          getRecord: () => ({ provider: 'claude', permissionMode: 'full-access' })
        },
        'side-chat',
        deletedNarrowBody
      )
    ).toEqual({ botId: fullBot.id, mode: 'ask' })

    // 3. Cross-agent ceilingAgent carried on the queued run clamps a wider codex chat after deletion.
    const deletedCrossBody = {
      origin: 'automation-run' as const,
      automationRun: {
        runId: 'r-del-3',
        automation: { id: 'wait-gone-3', name: 'Wait' },
        botId: unpinnedCrossCodex.id,
        ceilingAgent: 'claude' as const,
        trigger: 'manual' as const,
        instructionsLength: 3
      }
    }
    expect(
      requiredAutomationChatPermissionMode(
        {
          getSettings: () => ({
            agentPermissionDefault: 'full-access',
            agentPermissionOverrides: { claude: 'ask' }
          }),
          listBots: () => [unpinnedCrossCodex],
          listAutomations: () => [],
          getRecord: () => ({ provider: 'codex', permissionMode: 'full-access' })
        },
        'side-chat',
        deletedCrossBody
      )
    ).toEqual({ botId: unpinnedCrossCodex.id, mode: 'ask' })

    // 4. Fail closed: when the owning bot is also missing and ceiling cannot be established, refuse delivery.
    expect(
      requiredAutomationChatPermissionMode(
        {
          getSettings: () => ({ agentPermissionDefault: 'full-access' }),
          listBots: () => [],
          listAutomations: () => [],
          getRecord: () => ({ provider: 'claude', permissionMode: 'full-access' })
        },
        'side-chat',
        deletedAskBody
      )
    ).toEqual({ botId: askBot.id, mode: 'unsupported' })
  })

  it('forwards ceilingAgent from startConversation to startSession so cross-agent founding sessions clamp to the source bot (CWE-269)', async () => {
    const { botAutomationSessions } = await import('../bots/runs/bot-automation-sessions')
    const { resolveBotPermissionMode } = await import('../bots/bot-permission-mode')
    const seenPermissions: { explicitPermissionMode?: string; ceilingAgent?: string }[] = []
    const sessions = botAutomationSessions({
      chats: {
        sendToChat: async () => {
          throw new Error('unused')
        },
        sendToSession: async () => {
          throw new Error('unused')
        }
      },
      chatTakingMail: async () => null,
      startSession: async (_bot, _title, _message, _actsFor, _sessionId, _gates, permission) => {
        seenPermissions.push({
          explicitPermissionMode: permission?.explicitPermissionMode,
          ceilingAgent: permission?.ceilingAgent
        })
      },
      homeOf: () => 'owner',
      sendToGroupRoom: async () => {
        throw new Error('unused')
      }
    })
    const { permissionMode: _unpinned, ...codexRunBot } = makeTestBot({
      id: 'bot-cross-start',
      agent: 'codex'
    })
    await sessions.startConversation(codexRunBot, {
      text: 'Run task',
      title: 'Cross-agent run',
      actsFor: { actsFor: OWNER, automationId: 'auto-cross-1' },
      ceilingAgent: 'claude'
    })
    expect(seenPermissions).toEqual([{ explicitPermissionMode: undefined, ceilingAgent: 'claude' }])
    expect(
      resolveBotPermissionMode(
        {
          agentPermissionDefault: 'full-access',
          agentPermissionOverrides: { claude: 'ask' }
        },
        codexRunBot,
        { ceilingAgent: 'claude' }
      )
    ).toBe('ask')
  })

  it('prepares the exact automatic-claim card skipping held cards and re-prepares if card identity or fingerprint changes (CWE-863)', async () => {
    const { claimPreparedQueuedMessage } =
      await import('../native-chat/agent-session-wire/delivery/structured-agent-session-queued-messages')
    type ProposedCard = {
      kind: 'needs-admission'
      messageId: string
      fingerprint: string
      body: {
        kind: 'message'
        role: 'user'
        blocks: { type: 'text'; text: string }[]
        origin?: 'automation-run'
      }
    }
    const autoCard: ProposedCard = {
      kind: 'needs-admission',
      messageId: 'card-auto-2',
      fingerprint: 'fp-2',
      body: {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'run' }],
        origin: 'automation-run'
      }
    }
    // 1. Card 1 is held so automatic claim skips it and proposes card-auto-2; prepare narrows permission before claim.
    let chatMode = 'full-access'
    const preparedIds: string[] = []
    const claimedModes: string[] = []
    const result1 = await claimPreparedQueuedMessage({
      claim: async (admit) => {
        if (admit && !admit(autoCard)) {
          return autoCard
        }
        claimedModes.push(chatMode)
        return {
          kind: 'claimed',
          messageId: autoCard.messageId,
          clientMessageId: 'cm-1',
          body: autoCard.body,
          steer: false
        }
      },
      prepareQueuedMessage: async (card) => {
        preparedIds.push(`${card.messageId}:${card.fingerprint}`)
        chatMode = 'ask'
      },
      settleRefused: async () => {},
      isActive: () => true
    })
    expect(result1.kind).toBe('claimed')
    expect(preparedIds).toEqual(['card-auto-2:fp-2'])
    expect(claimedModes).toEqual(['ask'])

    // 2. If the card's fingerprint changes between prepare and claim, the stale preparation is NOT reused.
    const editedCard: ProposedCard = { ...autoCard, fingerprint: 'fp-2-edited' }
    let pass = 0
    const seenPrepared: string[] = []
    const refused: string[] = []
    await expect(
      claimPreparedQueuedMessage({
        claim: async (admit) => {
          pass += 1
          const proposed = pass === 1 ? autoCard : editedCard
          if (admit && !admit(proposed)) {
            return proposed
          }
          return {
            kind: 'claimed',
            messageId: proposed.messageId,
            clientMessageId: 'cm-2',
            body: proposed.body,
            steer: false
          }
        },
        prepareQueuedMessage: async (card) => {
          seenPrepared.push(`${card.messageId}:${card.fingerprint}`)
          if (card.fingerprint === 'fp-2-edited') {
            throw new Error('permission check refused updated card')
          }
        },
        settleRefused: async (messageId) => {
          refused.push(messageId)
        },
        isActive: () => true
      })
    ).rejects.toThrow('permission check refused updated card')
    expect(seenPrepared).toEqual(['card-auto-2:fp-2', 'card-auto-2:fp-2-edited'])
    expect(refused).toEqual(['card-auto-2'])
  })
})
