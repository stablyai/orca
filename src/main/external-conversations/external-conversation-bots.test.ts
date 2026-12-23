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
