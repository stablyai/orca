import { describe, expect, it } from 'vitest'
import { makeTestBot } from '../bots/core/bot.test-fixture'

describe('queued automation claim TOCTOU and no-approval owning bot explicit Ask ceilings', () => {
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

    // 3. TOCTOU: if the owning bot downgrades to ask AFTER Pass 1 prepared (in full-access) and
    //    BEFORE Pass 2 commits, live needsPrepare blocks the stale Full-access claim and narrows to ask.
    let liveBotMode: 'full-access' | 'ask' = 'full-access'
    let liveChatMode = 'full-access'
    const toctouPrepared: string[] = []
    const toctouClaimed: string[] = []
    let toctouPass = 0
    const result3 = await claimPreparedQueuedMessage({
      claim: async (admit) => {
        toctouPass += 1
        if (toctouPass === 2) {
          liveBotMode = 'ask'
        }
        if (admit && !admit(autoCard)) {
          return autoCard
        }
        toctouClaimed.push(liveChatMode)
        return {
          kind: 'claimed',
          messageId: autoCard.messageId,
          clientMessageId: 'cm-3',
          body: autoCard.body,
          steer: false
        }
      },
      needsPrepare: () => liveBotMode === 'ask' && liveChatMode !== 'ask',
      prepareQueuedMessage: async (card) => {
        toctouPrepared.push(`${card.messageId}:${liveBotMode}:${liveChatMode}`)
        if (liveBotMode === 'ask') {
          liveChatMode = 'ask'
        }
      },
      settleRefused: async () => {},
      getChatPermissionMode: () => liveChatMode,
      isActive: () => true
    })
    expect(result3.kind).toBe('claimed')
    expect(toctouPrepared).toEqual([
      'card-auto-2:full-access:full-access',
      'card-auto-2:ask:full-access'
    ])
    expect(toctouClaimed).toEqual(['ask'])
  })

  it('keeps an explicit Ask ceiling when the owning bot cannot express Ask (Pi/Aug) across existing and cross-agent chats (CWE-863)', async () => {
    const { resolveBotAutomationPermissionMode, resolveExistingChatAutomationPermission } =
      await import('#shared/bots/permissions/bot-external-reach-policy')
    const { enforceExistingChatAutomationPermission } =
      await import('../bots/runs/bot-automation-chat-permission')
    const { assertBotSessionPermissionSupported, resolveBotPermissionMode } =
      await import('../bots/bot-permission-mode')
    const settings = { agentPermissionDefault: 'full-access' as const }
    const piBot = makeTestBot({ id: 'bot-pi', agent: 'pi' })
    const augBot = makeTestBot({ id: 'bot-aug', agent: 'aug' })

    // Existing Claude chat must narrow to ask when a Pi or Aug bot's automation explicitly requires ask.
    expect(
      resolveExistingChatAutomationPermission({
        bot: piBot,
        chatAgent: 'claude',
        chatPermissionMode: 'full-access',
        explicitPermissionMode: 'ask',
        settings
      })
    ).toBe('ask')
    expect(
      resolveExistingChatAutomationPermission({
        bot: augBot,
        chatAgent: 'claude',
        chatPermissionMode: 'full-access',
        explicitPermissionMode: 'ask',
        settings
      })
    ).toBe('ask')

    // Existing Pi chat cannot enforce explicit ask -> fails closed ('unsupported').
    expect(
      resolveExistingChatAutomationPermission({
        bot: piBot,
        chatAgent: 'pi',
        chatPermissionMode: 'full-access',
        explicitPermissionMode: 'ask',
        settings
      })
    ).toBe('unsupported')

    // Pre-existing Pi bot without explicit ask is NOT silently blocked.
    expect(
      resolveExistingChatAutomationPermission({
        bot: piBot,
        chatAgent: 'claude',
        chatPermissionMode: 'full-access',
        settings
      })
    ).toBeNull()

    // enforceExistingChatAutomationPermission actually narrows Claude chat and refuses Pi chat.
    let chatProvider = 'claude'
    const applied: string[] = []
    const override = {
      getSettings: () => settings,
      host: async () => ({
        deps: {
          store: {
            readOnly: false,
            deletedChats: { hasSession: () => false },
            isSessionUnreadable: () => false,
            getRecord: () => ({
              provider: chatProvider,
              permissionMode: 'full-access',
              lease: { runtimeFence: 1 }
            })
          }
        },
        mutations: {
          setOption: async (_caller: { callerKey: string }, params: { value: string }) => {
            applied.push(params.value)
            return { ok: true }
          }
        }
      })
    }
    await enforceExistingChatAutomationPermission(
      null,
      piBot,
      'claude-side',
      { explicitPermissionMode: 'ask' },
      override
    )
    expect(applied).toEqual(['ask'])
    chatProvider = 'pi'
    await expect(
      enforceExistingChatAutomationPermission(
        null,
        piBot,
        'pi-side',
        { explicitPermissionMode: 'ask' },
        override
      )
    ).rejects.toThrow(/permission/)

    // Cross-agent new conversation from Pi bot targeting Claude starts in ask; new Pi chat with explicit ask fails closed.
    const claudeRunBot = makeTestBot({ id: 'bot-pi', agent: 'claude' })
    expect(
      resolveBotPermissionMode(settings, claudeRunBot, {
        explicitPermissionMode: 'ask',
        ceilingAgent: 'pi'
      })
    ).toBe('ask')
    expect(() =>
      assertBotSessionPermissionSupported(settings, claudeRunBot, {
        explicitPermissionMode: 'ask',
        ceilingAgent: 'pi'
      })
    ).not.toThrow()
    expect(() =>
      assertBotSessionPermissionSupported(settings, piBot, { explicitPermissionMode: 'ask' })
    ).toThrow(/permission/)
    expect(
      resolveBotAutomationPermissionMode({
        bot: piBot,
        explicitPermissionMode: 'ask',
        settings
      })
    ).toBe('ask')
  })
})
