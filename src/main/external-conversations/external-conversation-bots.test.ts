import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { botItemQuestionPostId } from '../bots/bot-item-question-origin-card'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { botChatFor, type ConversationBots } from './external-conversation-bots'
import {
  chatPaneKey,
  type ConversationChat,
  type ConversationChatHost
} from './external-conversation-chat'
import { DeliveryReceipts } from './external-conversation-delivery-receipts'
import type { ExternalConversationHost } from './external-conversation-host'
import { findLink, type ExternalConversationLinkStore } from './external-conversation-links'
import { ExternalConversationSeam } from './external-conversation-seam'
import type { ConversationKey } from './external-conversation-types'
import { deliverLocalMessage } from './local-connector-admission'

const FOLDER_A = 'folder-bot-alpha'
const FOLDER_B = 'folder-bot-beta'
const WORKTREE_A = folderWorkspaceKey(FOLDER_A)
const WORKTREE_B = folderWorkspaceKey(FOLDER_B)
const BOT_A = 'bot-alpha'
const BOT_B = 'bot-beta'
const SESSION_A = 'session-alpha-1'
const CONNECTOR_KEY: ConversationKey = {
  source: 'lark',
  externalId: 'cli_test_app:oc_dm_user_1'
}

type FolderRecord = { id: string; externalConversations?: ExternalConversationLink[] }

function makeStore(initial: Record<string, ExternalConversationLink[]>) {
  const folders = new Map<string, FolderRecord>(
    Object.entries(initial).map(([id, externalConversations]) => [
      id,
      { id, externalConversations }
    ])
  )
  const store: ExternalConversationLinkStore = {
    getWorktreeMeta: () => undefined,
    setWorktreeMeta: () => {},
    getRepos: () => [],
    getAllWorktreeMeta: () => ({}),
    getFolderWorkspaces: () => [...folders.values()],
    getFolderWorkspace: (id) => folders.get(id),
    updateFolderWorkspace: (id, patch) => {
      const current = folders.get(id)
      if (current) {
        folders.set(id, { ...current, ...patch })
      }
    }
  }
  return { store, folders }
}

const cleanups: (() => void)[] = []
afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()!()
  }
})

describe('botChatFor connector ownership across bots', () => {
  it('opens a new chat for Bot B instead of routing into Bot A when a connector moves', async () => {
    const linkForBotA: ExternalConversationLink = {
      ...CONNECTOR_KEY,
      sessionId: SESSION_A,
      agent: 'claude',
      paneKey: chatPaneKey(SESSION_A),
      bot: { kind: 'bot', botId: BOT_A },
      title: 'Private Bot A thread',
      seenAt: 1_700_000_001_000,
      muted: true,
      createdAt: 1_700_000_000_000
    }
    const { store, folders } = makeStore({
      [FOLDER_A]: [linkForBotA],
      [FOLDER_B]: []
    })
    const db = new OrchestrationDb(':memory:')
    const deliveredTo: { sessionId: string; text: string }[] = []
    let nextBetaSession = 0

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal ConversationChat stub covering methods used by deliverToChat.
    const chat = {
      deps: {
        store: { getConversation: () => ({ currentFence: 1 }) }
      },
      send: async (
        _caller: unknown,
        req: {
          envelope: { sessionId: string; clientOperationId: string }
          body: AgentJournalMessageItem
        }
      ) => {
        const text = req.body.blocks
          .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
          .map((block) => block.text)
          .join('\n')
        deliveredTo.push({ sessionId: req.envelope.sessionId, text })
        return {
          ok: true as const,
          value: {
            sessionId: req.envelope.sessionId,
            submission: {
              clientMessageId: req.envelope.clientOperationId,
              payloadFingerprint: req.envelope.clientOperationId,
              fence: 1,
              dispatchState: 'accepted' as const,
              providerItemId: null,
              reason: null,
              submittedAt: 1_700_000_002_000,
              resolvedAt: 1_700_000_002_000
            }
          }
        }
      },
      conversation: async () => ({
        journal: { queuedMessages: { returned: async () => [] } }
      })
    } as unknown as ConversationChat

    const chatHost: ConversationChatHost = {
      current: () => chat,
      ensure: async () => chat,
      onChanged: () => () => {}
    }

    const open = vi.fn<ConversationBots['open']>(async (target) => {
      if (target.botId === BOT_B) {
        nextBetaSession += 1
        return {
          worktreeId: WORKTREE_B,
          sessionId: `session-beta-${nextBetaSession}`,
          agent: 'claude'
        }
      }
      return { worktreeId: WORKTREE_A, sessionId: SESSION_A, agent: 'claude' }
    })

    const bots: ConversationBots = {
      refusal: () => null,
      open,
      workLinks: async () => []
    }

    const seam = new ExternalConversationSeam({
      store,
      receipts: new DeliveryReceipts(() => db),
      onWorkspaceRemoved: () => () => {},
      readHookRow: () => null,
      onAgentPaneChange: () => () => {},
      chatHost: () => chat
    })
    cleanups.push(() => {
      seam.dispose('connectors_disabled')
      db.close()
    })

    const host: ExternalConversationHost = { chat: chatHost, bots }

    const first = await deliverLocalMessage(seam, host, CONNECTOR_KEY, 'msg-beta-1', {
      agent: 'claude',
      target: { kind: 'bot', botId: BOT_B },
      prompt: 'Hello Bot B'
    })
    expect(first).toEqual({ outcome: 'accepted' })
    expect(deliveredTo).toEqual([{ sessionId: 'session-beta-1', text: 'Hello Bot B' }])
    expect(open).toHaveBeenCalledTimes(1)

    // Bot A's stale link is cleared and Bot B owns the link with fresh metadata.
    expect(folders.get(FOLDER_A)?.externalConversations).toEqual([])
    const linked = findLink(store, CONNECTOR_KEY)
    expect(linked?.workspace.worktreeId).toBe(WORKTREE_B)
    expect(linked?.link.sessionId).toBe('session-beta-1')
    expect(linked?.link.bot).toEqual({ kind: 'bot', botId: BOT_B })
    expect(linked?.link.title).not.toBe('Private Bot A thread')
    expect(linked?.link.muted).toBeUndefined()
    expect(linked?.link.seenAt).toBeNull()

    // A follow-up DM to Bot B reuses Bot B's chat rather than opening another chat.
    const second = await deliverLocalMessage(seam, host, CONNECTOR_KEY, 'msg-beta-2', {
      agent: 'claude',
      target: { kind: 'bot', botId: BOT_B },
      prompt: 'Follow-up for Bot B'
    })
    expect(second).toEqual({ outcome: 'accepted' })
    expect(open).toHaveBeenCalledTimes(1)
    expect(deliveredTo).toEqual([
      { sessionId: 'session-beta-1', text: 'Hello Bot B' },
      { sessionId: 'session-beta-1', text: 'Follow-up for Bot B' }
    ])
  })

  it('cancels a queued delivery on caller disconnect without disturbing an in-flight turn, and pins link bot/session', async () => {
    const linkForBotA: ExternalConversationLink = {
      ...CONNECTOR_KEY,
      sessionId: SESSION_A,
      agent: 'claude',
      paneKey: chatPaneKey(SESSION_A),
      bot: { kind: 'bot', botId: BOT_A },
      createdAt: 1_700_000_000_000
    }
    const { store } = makeStore({ [FOLDER_A]: [linkForBotA], [FOLDER_B]: [] })
    const db = new OrchestrationDb(':memory:')
    const deliveredTo: { sessionId: string; text: string }[] = []
    let releaseFirstSend!: () => void
    let firstSendEntered!: () => void
    const firstEntered = new Promise<void>((resolve) => {
      firstSendEntered = resolve
    })
    const firstGate = new Promise<void>((resolve) => {
      releaseFirstSend = resolve
    })
    let sendCount = 0

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal ConversationChat stub for seam queueing tests.
    const chat = {
      deps: {
        store: {
          getConversation: () => ({ currentFence: 1 })
        }
      },
      send: async (
        _caller: unknown,
        req: {
          envelope: { sessionId: string; clientOperationId: string }
          body: AgentJournalMessageItem
        }
      ) => {
        sendCount += 1
        if (sendCount === 1) {
          firstSendEntered()
          await firstGate
        }
        const text = req.body.blocks
          .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
          .map((block) => block.text)
          .join('\n')
        deliveredTo.push({ sessionId: req.envelope.sessionId, text })
        return {
          ok: true as const,
          value: {
            sessionId: req.envelope.sessionId,
            submission: {
              clientMessageId: req.envelope.clientOperationId,
              payloadFingerprint: req.envelope.clientOperationId,
              fence: 1,
              dispatchState: 'accepted' as const,
              providerItemId: null,
              reason: null,
              submittedAt: 1_700_000_002_000,
              resolvedAt: 1_700_000_002_000
            }
          }
        }
      },
      conversation: async () => ({
        sessionId: SESSION_A,
        title: 'Bot A',
        items: [],
        activeTurn: null
      }),
      subscribe: () => () => {}
    } as unknown as ConversationChat

    const bots: ConversationBots = {
      refusal: () => null,
      open: async (target) => ({
        worktreeId: target.botId === BOT_A ? WORKTREE_A : WORKTREE_B,
        sessionId: 'session-reopened',
        agent: 'claude',
        bot: target
      }),
      workLinks: async () => []
    }
    const host: ExternalConversationHost = {
      chat: { ensure: async () => chat, current: () => chat } as ConversationChatHost,
      bots
    }
    const seam = new ExternalConversationSeam({
      store,
      receipts: new DeliveryReceipts(() => db),
      readHookRow: () => null,
      onAgentPaneChange: () => () => {},
      onWorkspaceRemoved: () => () => {}
    })
    cleanups.push(() => {
      seam.dispose('connectors_disabled')
      db.close()
    })

    // 1) Queue a second delivery with a per-app signal while the first is in flight, then disconnect.
    const firstPromise = deliverLocalMessage(seam, host, CONNECTOR_KEY, 'msg-1', {
      agent: 'claude',
      target: { kind: 'bot', botId: BOT_A },
      prompt: 'already accepted turn'
    })
    await firstEntered

    const disconnectController = new AbortController()
    const queuedPromise = deliverLocalMessage(
      seam,
      host,
      CONNECTOR_KEY,
      'msg-2',
      {
        agent: 'claude',
        target: { kind: 'bot', botId: BOT_A },
        prompt: 'forwarded message that must be cancelled'
      },
      false,
      undefined,
      { signal: disconnectController.signal }
    )
    disconnectController.abort()
    const queuedResult = await queuedPromise
    expect(queuedResult.outcome).toBe('refused')

    releaseFirstSend()
    expect(await firstPromise).toEqual({ outcome: 'accepted' })
    expect(deliveredTo).toEqual([{ sessionId: SESSION_A, text: 'already accepted turn' }])

    // 2) Pin expectedSessionId: if the session changes while queued for the same bot, rebuildOnReset runs.
    let releaseHold!: () => void
    let holdEntered!: () => void
    const holdStarted = new Promise<void>((resolve) => {
      holdEntered = resolve
    })
    const holdGate = new Promise<void>((resolve) => {
      releaseHold = resolve
    })
    const holdDone = seam.queued(CONNECTOR_KEY, async () => {
      holdEntered()
      await holdGate
    })
    await holdStarted

    let rebuilt = false
    const relinkedSameBot = deliverLocalMessage(
      seam,
      host,
      CONNECTOR_KEY,
      'msg-3',
      {
        agent: 'claude',
        target: { kind: 'bot', botId: BOT_A },
        prompt: 'stale watermark prompt'
      },
      false,
      async () => {
        rebuilt = true
        return {
          agent: 'claude',
          target: { kind: 'bot', botId: BOT_A },
          prompt: 'rebuilt full-history prompt'
        }
      }
    )
    // Relink conversation to a newer session for the same bot while msg-3 is waiting in the queue.
    store.updateFolderWorkspace?.(FOLDER_A, {
      externalConversations: [
        {
          ...linkForBotA,
          sessionId: 'session-alpha-2',
          paneKey: chatPaneKey('session-alpha-2')
        }
      ]
    })
    releaseHold()
    await holdDone
    expect(await relinkedSameBot).toEqual({ outcome: 'accepted' })
    expect(rebuilt).toBe(true)
    expect(deliveredTo.at(-1)).toEqual({
      sessionId: 'session-alpha-2',
      text: 'rebuilt full-history prompt'
    })

    // 3) Pin expectedBotId: if the link moves to a different bot while queued, refuse without hijacking it.
    let releaseBotHold!: () => void
    let botHoldEntered!: () => void
    const botHoldStarted = new Promise<void>((resolve) => {
      botHoldEntered = resolve
    })
    const botHoldGate = new Promise<void>((resolve) => {
      releaseBotHold = resolve
    })
    const botHoldDone = seam.queued(CONNECTOR_KEY, async () => {
      botHoldEntered()
      await botHoldGate
    })
    await botHoldStarted

    const movedBot = deliverLocalMessage(seam, host, CONNECTOR_KEY, 'msg-4', {
      agent: 'claude',
      target: { kind: 'bot', botId: BOT_A },
      prompt: 'must not land in Bot B'
    })
    store.updateFolderWorkspace?.(FOLDER_A, { externalConversations: [] })
    store.updateFolderWorkspace?.(FOLDER_B, {
      externalConversations: [
        {
          ...CONNECTOR_KEY,
          sessionId: 'session-beta-owned',
          agent: 'claude',
          paneKey: chatPaneKey('session-beta-owned'),
          bot: { kind: 'bot', botId: BOT_B },
          createdAt: 1_700_000_005_000
        }
      ]
    })
    releaseBotHold()
    await botHoldDone
    expect(await movedBot).toEqual({ outcome: 'refused', reason: 'conversation_cancelled' })
    expect(deliveredTo.some((d) => d.sessionId === 'session-beta-owned')).toBe(false)
    expect(findLink(store, CONNECTOR_KEY)?.link.bot?.botId).toBe(BOT_B)

    // 4) Reset fallback: if another bot claims the key during await rebuildOnReset, refuse without hijacking it.
    store.updateFolderWorkspace?.(FOLDER_B, { externalConversations: [] })
    store.updateFolderWorkspace?.(FOLDER_A, { externalConversations: [linkForBotA] })
    const openSpy = vi.spyOn(bots, 'open')
    let releaseResetHold!: () => void
    let resetHoldEntered!: () => void
    const resetHoldStarted = new Promise<void>((resolve) => {
      resetHoldEntered = resolve
    })
    const resetHoldGate = new Promise<void>((resolve) => {
      releaseResetHold = resolve
    })
    const resetHoldDone = seam.queued(CONNECTOR_KEY, async () => {
      resetHoldEntered()
      await resetHoldGate
    })
    await resetHoldStarted

    let releaseRebuild!: () => void
    let rebuildEntered!: () => void
    const rebuildStarted = new Promise<void>((resolve) => {
      rebuildEntered = resolve
    })
    const rebuildGate = new Promise<void>((resolve) => {
      releaseRebuild = resolve
    })

    const resetFallback = deliverLocalMessage(
      seam,
      host,
      CONNECTOR_KEY,
      'msg-5',
      {
        agent: 'claude',
        target: { kind: 'bot', botId: BOT_A },
        prompt: 'stale before reset'
      },
      false,
      async () => {
        rebuildEntered()
        await rebuildGate
        return {
          agent: 'claude',
          target: { kind: 'bot', botId: BOT_A },
          prompt: 'rebuilt for bot A'
        }
      }
    )
    // Remove Bot A's link so send hits external_conversation_not_found and enters rebuildOnReset.
    store.updateFolderWorkspace?.(FOLDER_A, { externalConversations: [] })
    releaseResetHold()
    await resetHoldDone
    await rebuildStarted

    // While Bot A is rebuilding, Bot B takes ownership of CONNECTOR_KEY.
    store.updateFolderWorkspace?.(FOLDER_B, {
      externalConversations: [
        {
          ...CONNECTOR_KEY,
          sessionId: 'session-beta-claimed-mid-reset',
          agent: 'claude',
          paneKey: chatPaneKey('session-beta-claimed-mid-reset'),
          bot: { kind: 'bot', botId: BOT_B },
          createdAt: 1_700_000_006_000
        }
      ]
    })
    releaseRebuild()
    expect(await resetFallback).toEqual({ outcome: 'refused', reason: 'conversation_cancelled' })
    expect(openSpy).not.toHaveBeenCalled()
    expect(findLink(store, CONNECTOR_KEY)?.link.bot?.botId).toBe(BOT_B)
    expect(findLink(store, CONNECTOR_KEY)?.link.sessionId).toBe('session-beta-claimed-mid-reset')

    // 5) Initial unlinked start: if Bot B claims the key while Bot A's initial start is queued, refuse Bot A.
    store.updateFolderWorkspace?.(FOLDER_A, { externalConversations: [] })
    store.updateFolderWorkspace?.(FOLDER_B, { externalConversations: [] })
    openSpy.mockClear()
    let releaseInitHold!: () => void
    let initHoldEntered!: () => void
    const initHoldStarted = new Promise<void>((resolve) => {
      initHoldEntered = resolve
    })
    const initHoldGate = new Promise<void>((resolve) => {
      releaseInitHold = resolve
    })
    const initHoldDone = seam.queued(CONNECTOR_KEY, async () => {
      initHoldEntered()
      await initHoldGate
    })
    await initHoldStarted

    const unlinkedInitialA = deliverLocalMessage(seam, host, CONNECTOR_KEY, 'msg-6-init-a', {
      agent: 'claude',
      target: { kind: 'bot', botId: BOT_A },
      prompt: 'Bot A queued while key was unlinked'
    })
    // Bot B claims the unlinked key before Bot A's queued start runs.
    store.updateFolderWorkspace?.(FOLDER_B, {
      externalConversations: [
        {
          ...CONNECTOR_KEY,
          sessionId: 'session-beta-claimed-init',
          agent: 'claude',
          paneKey: chatPaneKey('session-beta-claimed-init'),
          bot: { kind: 'bot', botId: BOT_B },
          createdAt: 1_700_000_007_000
        }
      ]
    })
    releaseInitHold()
    await initHoldDone
    expect(await unlinkedInitialA).toEqual({
      outcome: 'refused',
      reason: 'conversation_cancelled'
    })
    expect(openSpy).not.toHaveBeenCalled()
    expect(findLink(store, CONNECTOR_KEY)?.link.bot?.botId).toBe(BOT_B)
    expect(findLink(store, CONNECTOR_KEY)?.link.sessionId).toBe('session-beta-claimed-init')

    // 6) Concurrent unlinked starts for the SAME bot both succeed and reuse the created link.
    store.updateFolderWorkspace?.(FOLDER_A, { externalConversations: [] })
    store.updateFolderWorkspace?.(FOLDER_B, { externalConversations: [] })
    openSpy.mockClear()
    const [sameBotFirst, sameBotSecond] = await Promise.all([
      deliverLocalMessage(seam, host, CONNECTOR_KEY, 'msg-7-same-a1', {
        agent: 'claude',
        target: { kind: 'bot', botId: BOT_A },
        prompt: 'first for A'
      }),
      deliverLocalMessage(seam, host, CONNECTOR_KEY, 'msg-8-same-a2', {
        agent: 'claude',
        target: { kind: 'bot', botId: BOT_A },
        prompt: 'second for A'
      })
    ])
    expect(sameBotFirst).toEqual({ outcome: 'accepted' })
    expect(sameBotSecond).toEqual({ outcome: 'accepted' })
    expect(openSpy).toHaveBeenCalledTimes(1)
    expect(findLink(store, CONNECTOR_KEY)?.link.bot?.botId).toBe(BOT_A)

    // 7) TOCTOU guard: if a non-chained writer (adoptRun) claims the key for Bot B while Bot A is inside bots.open, refuse and preserve Bot B's link.
    store.updateFolderWorkspace?.(FOLDER_A, { externalConversations: [] })
    store.updateFolderWorkspace?.(FOLDER_B, { externalConversations: [] })
    let releaseOpen!: () => void
    let openEntered!: () => void
    const openStarted = new Promise<void>((resolve) => {
      openEntered = resolve
    })
    const openGate = new Promise<void>((resolve) => {
      releaseOpen = resolve
    })
    openSpy.mockImplementationOnce(async (target) => {
      openEntered()
      await openGate
      return {
        worktreeId: WORKTREE_A,
        sessionId: 'session-alpha-mid-open',
        agent: 'claude',
        bot: target
      }
    })
    const toctouStartA = deliverLocalMessage(seam, host, CONNECTOR_KEY, 'msg-9-toctou-a', {
      agent: 'claude',
      target: { kind: 'bot', botId: BOT_A },
      prompt: 'Bot A suspended in bots.open'
    })
    await openStarted
    expect(
      seam.adoptRun(
        CONNECTOR_KEY,
        {
          worktreeId: WORKTREE_B,
          sessionId: 'session-beta-adopted',
          agent: 'claude',
          bot: { kind: 'bot', botId: BOT_B }
        },
        'Bot B adopted mid-open'
      )
    ).toBe(true)
    releaseOpen()
    expect(await toctouStartA).toEqual({ outcome: 'refused', reason: 'conversation_cancelled' })
    expect(deliveredTo.some((d) => d.sessionId === 'session-alpha-mid-open')).toBe(false)
    expect(findLink(store, CONNECTOR_KEY)?.link.bot?.botId).toBe(BOT_B)
    expect(findLink(store, CONNECTOR_KEY)?.link.sessionId).toBe('session-beta-adopted')
  })

  it('preserves old links with no bot field, bot-chat links, and item-ask button presses', async () => {
    const legacyKey: ConversationKey = { source: 'slack', externalId: 'T1:C1:1.0' }
    const homeKey: ConversationKey = { source: 'telegram', externalId: 'tg-1:chat-9:dm' }
    const askKey: ConversationKey = { source: 'slack', externalId: 'T1:C2:2.0:U_BOT_A' }
    const { store } = makeStore({
      [FOLDER_A]: [
        {
          ...legacyKey,
          sessionId: 'session-legacy',
          agent: 'claude',
          paneKey: chatPaneKey('session-legacy'),
          createdAt: 1_700_000_000_000
        },
        {
          ...homeKey,
          sessionId: 'session-home-a',
          agent: 'claude',
          paneKey: chatPaneKey('session-home-a'),
          bot: { kind: 'bot-chat', botId: BOT_A },
          createdAt: 1_700_000_000_000
        },
        {
          ...askKey,
          sessionId: 'session-ask-a',
          agent: 'claude',
          paneKey: chatPaneKey('session-ask-a'),
          bot: { kind: 'bot', botId: BOT_A },
          createdAt: 1_700_000_000_000
        }
      ]
    })

    const open = vi.fn<ConversationBots['open']>(async (target) => ({
      worktreeId: target.botId === BOT_B ? WORKTREE_B : WORKTREE_A,
      sessionId: target.kind === 'bot-chat' ? 'session-home-a' : 'session-opened-new',
      agent: 'claude'
    }))
    const pressItemAsk = vi.fn<NonNullable<ConversationBots['pressItemAsk']>>(async () => ({
      outcome: 'accepted'
    }))
    const bots: ConversationBots = {
      refusal: () => null,
      open,
      workLinks: async () => [],
      pressItemAsk
    }

    // Legacy link without a bot field still reuses its chat.
    const legacyChat = await botChatFor(store, bots, legacyKey, { kind: 'bot', botId: BOT_A }, {})
    expect(legacyChat).toMatchObject({ worktreeId: WORKTREE_A, sessionId: 'session-legacy' })

    // A bot-chat link upgraded to a dedicated bot thread still opens a new chat.
    const upgraded = await botChatFor(store, bots, homeKey, { kind: 'bot', botId: BOT_A }, {})
    expect(upgraded).toMatchObject({
      worktreeId: WORKTREE_A,
      sessionId: 'session-opened-new',
      bot: { kind: 'bot', botId: BOT_A }
    })

    // Same-bot item-ask button press still invokes pressItemAsk.
    const choice = { postId: botItemQuestionPostId('item-1', 3), index: 0 }
    const sameBotPress = await botChatFor(
      store,
      bots,
      askKey,
      { kind: 'bot', botId: BOT_A },
      { deliveryId: 'del-ask-1', choice }
    )
    expect(sameBotPress).toEqual({ outcome: 'accepted' })
    expect(pressItemAsk).toHaveBeenCalledTimes(1)

    // Cross-bot item-ask button press does not pass Bot A's link to Bot B or open a chat.
    open.mockClear()
    const crossBotPress = await botChatFor(
      store,
      bots,
      askKey,
      { kind: 'bot', botId: BOT_B },
      { deliveryId: 'del-ask-2', choice }
    )
    expect(crossBotPress).toEqual({ outcome: 'refused', reason: 'prompt_unsupported' })
    expect(pressItemAsk).toHaveBeenCalledTimes(1)
    expect(open).not.toHaveBeenCalled()
  })
})
