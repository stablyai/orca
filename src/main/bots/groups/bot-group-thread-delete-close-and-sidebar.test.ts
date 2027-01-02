import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { BotGroupRemoteMember, BotGroupTurn } from '#shared/bots/groups/bot-group'
import { botGroupRoomMailAddress } from '#shared/bots/groups/bot-group-room-mail'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import * as structuredClose from '../../runtime/agent-session/lifecycle/structured-agent-session-close'
import {
  selectLatestSurvivingRoomPreview,
  type StoredSidebarLatest
} from '../../runtime/orchestration/db/bot-groups/bot-group-sidebar-preview'
import { journalSubmission } from '../chats/bot-journal-submission.test-fixture'
import * as botMailChat from '../chats/bot-mail-chat'
import * as botSideChatHandover from '../runs/bot-side-chat-handover'
import { noteBotGroupMemberReply } from './bot-group-latest'
import { deleteBotGroupThread } from './bot-group-membership'
import { remoteRoomMailArrived } from './bot-group-remote-answers'
import { room, setup } from './bot-group-recovery.test-fixture'

const REMOTE_MEMBER: BotGroupRemoteMember = {
  environmentId: 'env-mac',
  botId: 'remote-1',
  chatSessionId: 'remote-home-1',
  computer: 'Work Mac',
  joinedAfter: 0,
  name: 'RemoteScout',
  avatar: null,
  agent: 'claude'
}

function makeTurn(sessionId: string, operationId: string, reply?: string): BotGroupTurn {
  return {
    operationId,
    botId: 'scout',
    botName: 'Scout',
    avatar: null,
    agent: 'claude',
    sessionId,
    ...(reply !== undefined ? { reply, endedAt: 500 } : {})
  }
}

afterEach(() => {
  setStructuredAgentSessionHost(null)
  vi.restoreAllMocks()
})

describe('deleteBotGroupThread (session close & sidebar latest invariants)', () => {
  it('installs a cold chat host before closing former bot-home sessions', async () => {
    const closeChildSpy = vi
      .spyOn(structuredClose, 'closeStructuredAgentSessionChild')
      .mockResolvedValue({ stopped: true, closeAttempted: true })
    const handoverSpy = vi
      .spyOn(botSideChatHandover, 'handOverBotChatToHome')
      .mockResolvedValue({ handedOver: false, targetSessionId: null, notified: false })
    const formerSessionId = 'bot-group-member-cold-former'
    const currentSessionId = 'bot-group-member-cold-current'
    const writerHome = folderWorkspaceKey('fw-writer')
    const scoutHome = folderWorkspaceKey('fw-scout')
    let ensuredCalls = 0
    const { groups, store } = setup({
      bots: {
        records: {
          enabled: () => true,
          assertEnabled: () => {},
          list: () => [
            { id: 'scout', name: 'Scout', hostId: 'local', folderWorkspaceId: 'fw-scout' },
            { id: 'writer', name: 'Writer', hostId: 'local', folderWorkspaceId: 'fw-writer' }
          ]
        }
      },
      parts: {
        chatHost: {
          ensureStructuredAgentSessionHost: async () => {
            ensuredCalls += 1
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow cold-booted host stub supplies only lookups read by closeThreadSessions and botOfSession.
            setStructuredAgentSessionHost({
              deps: {
                store: {
                  getRecord: () => null,
                  getConversation: (id: string) =>
                    id === formerSessionId
                      ? { sessionId: id, location: { workspaceId: writerHome } }
                      : id === currentSessionId
                        ? { sessionId: id, location: { workspaceId: scoutHome } }
                        : null,
                  listConversations: () => []
                }
              },
              hasSession: () => false,
              reads: { agentStarting: () => false, startWindingDown: () => false },
              tabs: { isSessionTabVisible: () => false },
              publishBackgroundTasks: () => {}
            } as never)
          }
        }
      }
    })
    store.put({
      ...room('group-cold-host'),
      threads: [
        {
          id: 'bot-group-thread-cold',
          createdAt: 10,
          members: [{ botId: 'scout', sessionId: currentSessionId }],
          formerSessionIds: [formerSessionId]
        }
      ]
    })

    setStructuredAgentSessionHost(null)

    await deleteBotGroupThread(groups, {
      groupId: 'group-cold-host',
      threadId: 'bot-group-thread-cold'
    })

    expect(ensuredCalls).toBeGreaterThanOrEqual(1)
    expect(closeChildSpy.mock.calls.map(([sessionId]) => sessionId)).toEqual(
      expect.arrayContaining([currentSessionId, formerSessionId])
    )
    expect(handoverSpy).toHaveBeenCalledWith(
      groups.runtime,
      expect.objectContaining({ id: 'writer' }),
      expect.objectContaining({ sessionIds: [formerSessionId], chatId: formerSessionId })
    )
  })

  it('refuses thread deletion when a member chat exit is unproven, preserves the thread, and succeeds on retry', async () => {
    const handoverSpy = vi
      .spyOn(botSideChatHandover, 'handOverBotChatToHome')
      .mockResolvedValue({ handedOver: false, targetSessionId: null, notified: false })
    const changed = vi.fn()
    const applyLayoutCommand = vi.fn(async () => ({ ok: true }))
    const base = room('group-unproven-close')
    const workspace = folderWorkspaceKey(base.folderWorkspaceId)
    const sessionA = 'bot-group-member-unproven-a'
    const sessionB = 'bot-group-member-unproven-b'
    const { groups, store } = setup({
      bots: {
        notifyBotGroupsChanged: changed,
        records: {
          enabled: () => true,
          assertEnabled: () => {},
          list: () => [
            { id: 'scout', name: 'Scout', hostId: 'local', folderWorkspaceId: 'fw-scout' },
            { id: 'writer', name: 'Writer', hostId: 'local', folderWorkspaceId: 'fw-writer' }
          ]
        }
      },
      parts: {
        chatHost: { ensureStructuredAgentSessionHost: async () => {} },
        sessions: {
          getWorkspaceSessionForWorktree: () => ({
            unifiedTabs: {
              [workspace]: [
                { id: 'tab-main', contentType: 'room', entityId: base.id },
                { id: 'tab-t1', contentType: 'room', entityId: 'bot-group-thread-unproven' }
              ]
            }
          })
        },
        layout: { applyLayoutCommand }
      }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow host stub supplies only session lookups checked during thread close.
    setStructuredAgentSessionHost({
      deps: {
        store: {
          getRecord: () => null,
          getConversation: (id: string) =>
            id === sessionA
              ? { sessionId: id, location: { workspaceId: folderWorkspaceKey('fw-scout') } }
              : id === sessionB
                ? { sessionId: id, location: { workspaceId: folderWorkspaceKey('fw-writer') } }
                : null,
          listConversations: () => []
        }
      },
      hasSession: () => true,
      reads: { agentStarting: () => false, startWindingDown: () => false },
      tabs: { isSessionTabVisible: () => false },
      publishBackgroundTasks: () => {}
    } as never)
    store.put({
      ...base,
      threads: [
        {
          id: 'bot-group-thread-unproven',
          createdAt: 10,
          members: [
            { botId: 'scout', sessionId: sessionA },
            { botId: 'writer', sessionId: sessionB }
          ]
        }
      ]
    })
    store.append(
      {
        id: 'msg-unproven',
        groupId: base.id,
        threadId: 'bot-group-thread-unproven',
        author: { kind: 'owner' },
        text: 'Still running',
        createdAt: 200,
        turns: [makeTurn(sessionB, 'op-unproven')]
      },
      new Map([['op-unproven', 'ctx-unproven']]),
      (m) => m.text
    )

    let allowSessionBClose = false
    const closeChildSpy = vi
      .spyOn(structuredClose, 'closeStructuredAgentSessionChild')
      .mockImplementation(async (sessionId) => {
        if (sessionId === sessionB && !allowSessionBClose) {
          return {
            stopped: false,
            closeAttempted: true,
            reason: 'provider child exit was not proven'
          }
        }
        return { stopped: true, closeAttempted: true }
      })

    await expect(
      deleteBotGroupThread(groups, {
        groupId: base.id,
        threadId: 'bot-group-thread-unproven'
      })
    ).rejects.toMatchObject({
      name: 'BotFailureError',
      data: { botFailure: { code: 'groupThreadCloseFailed' } }
    })

    expect(store.get(base.id).threads?.map((t) => t.id)).toEqual(['bot-group-thread-unproven'])
    expect(store.roomMessages(base.id, 'bot-group-thread-unproven', 40).map((m) => m.id)).toEqual([
      'msg-unproven'
    ])
    expect(applyLayoutCommand).not.toHaveBeenCalled()
    expect(changed).not.toHaveBeenCalled()
    expect(handoverSpy).not.toHaveBeenCalledWith(
      groups.runtime,
      expect.objectContaining({ id: 'writer' }),
      expect.anything()
    )

    allowSessionBClose = true
    closeChildSpy.mockImplementation(async (sessionId) =>
      sessionId === sessionB
        ? {
            stopped: false,
            closeAttempted: true,
            whenStartEnds: Promise.resolve(true)
          }
        : { stopped: true, closeAttempted: true }
    )

    const updated = await deleteBotGroupThread(groups, {
      groupId: base.id,
      threadId: 'bot-group-thread-unproven'
    })
    expect(updated.threads).toBeUndefined()
    expect(store.get(base.id).threads).toBeUndefined()
    expect(store.roomMessages(base.id, 'bot-group-thread-unproven', 40)).toEqual([])
    expect(applyLayoutCommand).toHaveBeenCalledWith({
      type: 'closeTabs',
      workspace,
      tabIds: ['tab-t1'],
      force: true
    })
    expect(changed).toHaveBeenCalledWith([base.id])
  })

  it('preserves remote answer received timestamp when deleting an empty thread or reconstructing after a newer thread is deleted', async () => {
    vi.spyOn(botMailChat, 'closeMemberChatWithOutcome').mockResolvedValue({
      stopped: true,
      closeAttempted: true
    })
    const base = room('group-remote-latest-at')
    const { db, groups, store } = setup()
    store.put({
      ...base,
      remoteMembers: [REMOTE_MEMBER],
      threads: [
        {
          id: 'bot-group-thread-empty',
          createdAt: 10,
          members: [{ botId: 'scout', sessionId: 'bot-group-member-empty' }]
        },
        {
          id: 'bot-group-thread-newer',
          createdAt: 20,
          members: [{ botId: 'scout', sessionId: 'bot-group-member-newer' }]
        }
      ]
    })
    const conversation = db.peerMail.openHomePeerMailConversation({
      environmentId: REMOTE_MEMBER.environmentId,
      peerFingerprint: 'fp-mac',
      localParty: botGroupRoomMailAddress(base.id),
      localPaneKey: null
    })
    store.append(
      {
        id: 'msg-main-remote-at',
        groupId: base.id,
        author: { kind: 'owner' },
        text: '@RemoteScout status?',
        createdAt: 100,
        turns: [],
        remoteAsks: [{ ...REMOTE_MEMBER, requestId: 'ask-main-at', state: 'sent' }]
      },
      new Map(),
      (m) => m.text
    )
    const receivedIso = '2026-06-01 00:05:00'
    const receivedMs = Date.parse('2026-06-01T00:05:00.000Z')
    db.peerMail.insertPeerMailMessage({
      conversationId: conversation.conversation_id,
      remoteParty: 'orca_session_id:remote-scout',
      message: {
        id: 'msg_remote_answer_at',
        from: 'RemoteScout on Work Mac',
        to: botGroupRoomMailAddress(base.id),
        subject: 'Re: status?',
        body: 'Remote main answer',
        threadId: 'ask-main-at',
        payload: JSON.stringify({
          requestId: 'ask-main-at',
          botAnswer: { answers: 'your question' }
        })
      }
    })
    db.db
      .prepare('UPDATE messages SET created_at = ? WHERE id = ?')
      .run(receivedIso, 'msg_remote_answer_at')
    remoteRoomMailArrived(groups, base.id)

    expect(store.listing().find((entry) => entry.id === base.id)?.latest).toEqual({
      authorName: 'RemoteScout',
      text: 'Remote main answer',
      at: receivedMs
    })

    await deleteBotGroupThread(groups, {
      groupId: base.id,
      threadId: 'bot-group-thread-empty'
    })
    expect(store.listing().find((entry) => entry.id === base.id)?.latest).toEqual({
      authorName: 'RemoteScout',
      text: 'Remote main answer',
      at: receivedMs
    })

    store.append(
      {
        id: 'msg-newer-thread',
        groupId: base.id,
        threadId: 'bot-group-thread-newer',
        author: { kind: 'owner' },
        text: 'Newer thread post',
        createdAt: receivedMs + 5_000,
        turns: []
      },
      new Map(),
      (m) => m.text
    )
    expect(store.listing().find((entry) => entry.id === base.id)?.latest?.text).toBe(
      'Newer thread post'
    )

    await deleteBotGroupThread(groups, {
      groupId: base.id,
      threadId: 'bot-group-thread-newer'
    })
    expect(store.listing().find((entry) => entry.id === base.id)?.latest).toEqual({
      authorName: 'RemoteScout',
      text: 'Remote main answer',
      at: receivedMs
    })
  })

  it('preserves and reconstructs sidebar latest by activity order when a main-room reply finishes after a sibling thread post', async () => {
    vi.spyOn(botMailChat, 'closeMemberChatWithOutcome').mockResolvedValue({
      stopped: true,
      closeAttempted: true
    })
    const mainSessionId = 'bot-group-member-activity-main'
    const base = room('group-activity-order')
    const { groups, store } = setup({
      parts: {
        chatHost: { ensureStructuredAgentSessionHost: async () => {} }
      }
    })
    store.put({
      ...base,
      members: [{ botId: 'scout', sessionId: mainSessionId }],
      threads: [
        {
          id: 'bot-group-thread-sibling',
          createdAt: 10,
          members: [{ botId: 'scout', sessionId: 'bot-group-member-activity-sibling' }]
        },
        {
          id: 'bot-group-thread-empty',
          createdAt: 20,
          members: [{ botId: 'scout', sessionId: 'bot-group-member-activity-empty' }]
        },
        {
          id: 'bot-group-thread-fourth',
          createdAt: 30,
          members: [{ botId: 'scout', sessionId: 'bot-group-member-activity-fourth' }]
        }
      ]
    })

    store.append(
      {
        id: 'msg-post-a',
        groupId: base.id,
        author: { kind: 'owner' },
        text: 'Post A in main',
        createdAt: 100,
        turns: [makeTurn(mainSessionId, 'op-post-a')]
      },
      new Map(),
      (m) => m.text
    )
    store.append(
      {
        id: 'msg-post-b',
        groupId: base.id,
        threadId: 'bot-group-thread-sibling',
        author: { kind: 'owner' },
        text: 'Post B in sibling',
        createdAt: 200,
        turns: []
      },
      new Map(),
      (m) => m.text
    )

    const items: AgentJournalRenderItem[] = [
      {
        itemId: agentJournalSubmissionKey('op-post-a'),
        revision: 1,
        sequence: 1,
        observedAt: 101,
        turnScope: { kind: 'turn', turnItemId: 'turn-post-a' },
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Post A in main' }] }
      },
      {
        itemId: 'turn-post-a',
        revision: 1,
        sequence: 2,
        observedAt: 300,
        turnScope: { kind: 'turn', turnItemId: 'turn-post-a' },
        body: {
          kind: 'turn',
          turnId: 'turn-post-a',
          state: 'completed',
          outcome: 'success',
          userItemId: agentJournalSubmissionKey('op-post-a'),
          startedAt: 101,
          completedAt: 300
        }
      },
      {
        itemId: 'reply-post-a',
        revision: 1,
        sequence: 3,
        observedAt: 300,
        turnScope: { kind: 'turn', turnItemId: 'turn-post-a' },
        body: {
          kind: 'message',
          role: 'assistant',
          blocks: [{ type: 'text', text: 'Reply to A after B' }]
        }
      }
    ]
    const submissions = [
      journalSubmission({
        clientMessageId: 'op-post-a',
        answeredInTurn: { turnItemId: 'turn-post-a', via: 'start' }
      })
    ]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow host stub supplies only journalReads and store lookups for noteBotGroupMemberReply.
    setStructuredAgentSessionHost({
      deps: {
        store: { getRecord: () => null, getConversation: () => null, listConversations: () => [] }
      },
      publishBackgroundTasks: () => {},
      journalReads: async () => ({
        operationWindow: async () => ({ snapshot: { items, submissions }, complete: true })
      })
    } as never)

    await noteBotGroupMemberReply(groups.runtime, mainSessionId, 'turn-post-a')
    expect(store.listing().find((entry) => entry.id === base.id)?.latest).toEqual({
      authorName: 'Scout',
      text: 'Reply to A after B',
      at: 300
    })

    await deleteBotGroupThread(groups, {
      groupId: base.id,
      threadId: 'bot-group-thread-empty'
    })
    expect(store.listing().find((entry) => entry.id === base.id)?.latest).toEqual({
      authorName: 'Scout',
      text: 'Reply to A after B',
      at: 300
    })

    store.append(
      {
        id: 'msg-post-c',
        groupId: base.id,
        threadId: 'bot-group-thread-fourth',
        author: { kind: 'owner' },
        text: 'Post C in fourth',
        createdAt: 400,
        turns: []
      },
      new Map(),
      (m) => m.text
    )
    expect(store.listing().find((entry) => entry.id === base.id)?.latest?.text).toBe(
      'Post C in fourth'
    )

    await deleteBotGroupThread(groups, {
      groupId: base.id,
      threadId: 'bot-group-thread-fourth'
    })
    expect(store.listing().find((entry) => entry.id === base.id)?.latest).toEqual({
      authorName: 'Scout',
      text: 'Reply to A after B',
      at: 300
    })
  })

  it('refuses thread deletion when automation handover fails, re-runs handover on retry after session eviction, and keeps closeMemberChat best-effort', async () => {
    const memberSessionId = 'bot-group-member-handover-fail'
    const threadId = 'bot-group-thread-handover'
    const base = room('group-handover-fail')
    const workspace = folderWorkspaceKey(base.folderWorkspaceId)
    const changed = vi.fn()
    const applyLayoutCommand = vi.fn(async () => ({ ok: true }))
    let sessionInHost = true
    let retargetSucceeds = false
    let automation = {
      id: 'auto-thread-1',
      name: 'Watch thread',
      enabled: true,
      bot: { botId: 'scout', runsIn: 'chat' as const, chat: { sessionId: memberSessionId } }
    }
    const updateMany = vi.fn(
      async (entries: readonly { id: string; updates: { clearBotChat?: unknown } }[]) => {
        if (!retargetSucceeds) {
          return entries.map((entry) => ({
            id: entry.id,
            error: new Error('Bots are turned off.')
          }))
        }
        automation = {
          ...automation,
          bot: { botId: 'scout', runsIn: 'chat' as const } as typeof automation.bot
        }
        return entries.map((entry) => ({ id: entry.id, automation }))
      }
    )
    const { db, groups, store } = setup({
      bots: {
        notifyBotGroupsChanged: changed,
        botItems: { existingStore: async () => null },
        records: {
          enabled: () => true,
          assertEnabled: () => {},
          list: () => [
            {
              id: 'scout',
              name: 'Scout',
              hostId: 'local',
              folderWorkspaceId: 'fw-scout',
              chatSessionId: 'bot-home-scout-handover'
            }
          ]
        }
      },
      parts: {
        chatHost: { ensureStructuredAgentSessionHost: async () => {} },
        mail: { notifyMessageArrived: vi.fn() },
        commands: { automations: { list: () => [automation], updateMany } },
        sessions: {
          getWorkspaceSessionForWorktree: () => ({
            unifiedTabs: {
              [workspace]: [
                { id: 'tab-main', contentType: 'room', entityId: base.id },
                { id: 'tab-t1', contentType: 'room', entityId: threadId }
              ]
            }
          })
        },
        layout: { applyLayoutCommand }
      }
    })
    groups.runtime.parts.orchestration.getExistingOrchestrationDb = () => db
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow host stub tracks whether the member session was already evicted before retry.
    setStructuredAgentSessionHost({
      deps: {
        store: {
          getRecord: () => null,
          getConversation: (id: string) =>
            sessionInHost && id === memberSessionId
              ? { sessionId: id, location: { workspaceId: folderWorkspaceKey('fw-scout') } }
              : null,
          listConversations: () => []
        }
      },
      hasSession: (id: string) => sessionInHost && id === memberSessionId,
      reads: { agentStarting: () => false, startWindingDown: () => false },
      tabs: { isSessionTabVisible: () => false },
      publishBackgroundTasks: () => {}
    } as never)
    vi.spyOn(structuredClose, 'closeStructuredAgentSessionChild').mockImplementation(
      async (sessionId) => {
        if (sessionId === memberSessionId) {
          sessionInHost = false
        }
        return { stopped: true, closeAttempted: true }
      }
    )

    store.put({
      ...base,
      threads: [
        { id: threadId, createdAt: 10, members: [{ botId: 'scout', sessionId: memberSessionId }] }
      ]
    })
    store.append(
      {
        id: 'msg-handover',
        groupId: base.id,
        threadId,
        author: { kind: 'owner' },
        text: 'Linked automation prompt',
        createdAt: 200,
        turns: [makeTurn(memberSessionId, 'op-handover')]
      },
      new Map([['op-handover', 'ctx-handover']]),
      (m) => m.text
    )

    await expect(
      botMailChat.closeMemberChat(groups.runtime, { botId: 'scout', sessionId: memberSessionId })
    ).resolves.toBeUndefined()
    expect(updateMany).toHaveBeenCalledTimes(1)

    sessionInHost = true
    updateMany.mockClear()
    await expect(
      deleteBotGroupThread(groups, { groupId: base.id, threadId })
    ).rejects.toMatchObject({
      name: 'BotFailureError',
      data: { botFailure: { code: 'groupThreadHandoverFailed' } }
    })
    expect(sessionInHost).toBe(false)
    expect(store.get(base.id).threads?.map((t) => t.id)).toEqual([threadId])
    expect(store.roomMessages(base.id, threadId, 40).map((m) => m.id)).toEqual(['msg-handover'])
    expect(applyLayoutCommand).not.toHaveBeenCalled()
    expect(changed).not.toHaveBeenCalled()

    retargetSucceeds = true
    updateMany.mockClear()
    const updated = await deleteBotGroupThread(groups, { groupId: base.id, threadId })
    expect(updateMany).toHaveBeenCalledWith([
      { id: 'auto-thread-1', updates: { clearBotChat: true } }
    ])
    expect(updated.threads).toBeUndefined()
    expect(store.get(base.id).threads).toBeUndefined()
    expect(store.roomMessages(base.id, threadId, 40)).toEqual([])
    expect(applyLayoutCommand).toHaveBeenCalledWith({
      type: 'closeTabs',
      workspace,
      tabIds: ['tab-t1'],
      force: true
    })
  })

  it('selectLatestSurvivingRoomPreview uses a transitive total order invariant across all room permutations', () => {
    const roomA: StoredSidebarLatest = {
      authorName: null,
      text: 'Owner A',
      at: 100,
      sequence: 3,
      tie: -1,
      threadId: 'room-a'
    }
    const roomB: StoredSidebarLatest = {
      authorName: 'Scout',
      text: 'Bot B',
      at: 400,
      sequence: 1,
      tie: 5,
      threadId: 'room-b'
    }
    const roomL: StoredSidebarLatest = {
      authorName: 'Writer',
      text: 'Legacy L',
      at: 200,
      sequence: 2,
      tie: 0,
      threadId: 'room-l'
    }
    const recorded = new Map<string, StoredSidebarLatest>([
      ['room-a', roomA],
      ['room-b', roomB]
    ])
    const fallbacks = new Map<string, StoredSidebarLatest>([
      ['room-a', roomA],
      ['room-b', { ...roomB, tie: 0 }],
      ['room-l', roomL]
    ])
    const readFallback = (roomId: string) => fallbacks.get(roomId) ?? null
    const permutations = [
      ['room-a', 'room-b', 'room-l'],
      ['room-a', 'room-l', 'room-b'],
      ['room-b', 'room-a', 'room-l'],
      ['room-b', 'room-l', 'room-a'],
      ['room-l', 'room-a', 'room-b'],
      ['room-l', 'room-b', 'room-a']
    ]
    expect(
      permutations.map((order) => selectLatestSurvivingRoomPreview(order, recorded, readFallback))
    ).toEqual(Array.from({ length: 6 }, () => roomB))
    expect(selectLatestSurvivingRoomPreview(['room-a', 'room-b'], recorded, readFallback)).toEqual(
      roomA
    )
    expect(selectLatestSurvivingRoomPreview(['room-b', 'room-a'], recorded, readFallback)).toEqual(
      roomA
    )
  })
})
