import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { BotFailureError } from '#shared/bots/core/bot-failure-copy'
import type { BotGroup, BotGroupRemoteMember, BotGroupTurn } from '#shared/bots/groups/bot-group'
import { botGroupRoomMailAddress } from '#shared/bots/groups/bot-group-room-mail'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import * as botSubsystemsSlot from '../../runtime/construction/bot-subsystems-slot'
import { BOT_GROUP_METHODS } from '../../runtime/rpc/methods/bots/groups/bot-groups'
import { journalSubmission } from '../chats/bot-journal-submission.test-fixture'
import * as botMailChat from '../chats/bot-mail-chat'
import { noteBotGroupMemberReply } from './bot-group-latest'
import { deleteBotGroupThread } from './bot-group-membership'
import { remoteRoomMailArrived } from './bot-group-remote-answers'
import { runtimeBotGroups } from './bot-group-runtime'
import { heldGroupMail } from './bot-group-runtime-registry'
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

describe('deleteBotGroupThread', () => {
  it('deletes only target thread rows atomically, preserves main/sibling threads and sidebarOrder, and recomputes sidebar latest', async () => {
    const closeSpy = vi
      .spyOn(botMailChat, 'closeMemberChatWithOutcome')
      .mockResolvedValue({ stopped: true, closeAttempted: true })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow host stub supplies only session lookups checked by closeThreadSessions.
    setStructuredAgentSessionHost({
      deps: {
        store: {
          getRecord: () => null,
          getConversation: (id: string) =>
            id === 'bot-group-member-t1-scout'
              ? { sessionId: id, location: { workspaceId: folderWorkspaceKey('fw-scout') } }
              : id === 'bot-group-member-t1-writer'
                ? { sessionId: id, location: { workspaceId: folderWorkspaceKey('fw-writer') } }
                : null,
          listConversations: () => []
        }
      },
      hasSession: () => false,
      reads: { agentStarting: () => false, startWindingDown: () => false },
      tabs: { isSessionTabVisible: () => false },
      publishBackgroundTasks: () => {}
    } as never)
    const changed = vi.fn()
    const applyLayoutCommand = vi.fn(async () => ({ ok: true }))
    const base = room('group-1')
    const workspace = folderWorkspaceKey(base.folderWorkspaceId)
    const { db, groups, store } = setup({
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
        sessions: {
          getWorkspaceSessionForWorktree: () => ({
            unifiedTabs: {
              [workspace]: [
                { id: 'tab-main', contentType: 'room', entityId: 'group-1' },
                { id: 'tab-t1', contentType: 'room', entityId: 'bot-group-thread-1' },
                { id: 'tab-t2', contentType: 'room', entityId: 'bot-group-thread-2' }
              ]
            }
          })
        },
        layout: { applyLayoutCommand }
      }
    })

    const group: BotGroup = {
      ...base,
      revision: 4,
      members: [{ botId: 'scout', sessionId: 'bot-group-member-main' }],
      remoteMembers: [REMOTE_MEMBER],
      threads: [
        {
          id: 'bot-group-thread-1',
          createdAt: 10,
          title: 'First topic',
          members: [
            { botId: 'scout', sessionId: 'bot-group-member-t1-scout' },
            { botId: 'writer', sessionId: 'bot-group-member-t1-writer' }
          ],
          formerSessionIds: ['bot-group-member-t1-former']
        },
        {
          id: 'bot-group-thread-2',
          createdAt: 20,
          title: 'Second topic',
          members: [{ botId: 'scout', sessionId: 'bot-group-member-t2-scout' }]
        }
      ]
    }
    store.put(group)
    store.setSidebarOrder(group.id, 7)

    // Seed messages in main room, thread-2, and thread-1 (newest in thread-1 so sidebar.latest points there).
    const mainMsg = store.append(
      {
        id: 'msg-main',
        groupId: group.id,
        author: { kind: 'owner' },
        text: 'Main hello',
        createdAt: 100,
        turns: [makeTurn('bot-group-member-main', 'op-main')]
      },
      new Map([['op-main', 'ctx-main']]),
      (m) => m.text
    )
    const t2Msg = store.append(
      {
        id: 'msg-t2',
        groupId: group.id,
        threadId: 'bot-group-thread-2',
        author: { kind: 'owner' },
        text: 'Thread 2 prompt',
        createdAt: 200,
        turns: [makeTurn('bot-group-member-t2-scout', 'op-t2', 'Thread 2 reply')],
        remoteAsks: [{ ...REMOTE_MEMBER, requestId: 'ask-t2', state: 'sent' }]
      },
      new Map([['op-t2', 'ctx-t2']]),
      (m) => m.text
    )
    const t1Msg = store.append(
      {
        id: 'msg-t1',
        groupId: group.id,
        threadId: 'bot-group-thread-1',
        author: { kind: 'owner' },
        text: 'Thread 1 newest prompt',
        createdAt: 300,
        turns: [makeTurn('bot-group-member-t1-scout', 'op-t1')],
        remoteAsks: [{ ...REMOTE_MEMBER, requestId: 'ask-t1', state: 'sent' }]
      },
      new Map([['op-t1', 'ctx-t1']]),
      (m) => m.text
    )

    // Seed auxiliary tables for main, thread-2, and thread-1.
    store.bindWorker('dispatch-main', 'op-main')
    store.bindWorker('dispatch-t1', 'op-t1')
    store.bindWorker('dispatch-t2', 'op-t2')
    store.bindPeerMail('peer-main', 'op-main')
    store.bindPeerMail('peer-t1', 'op-t1')
    store.bindPeerMail('peer-t2', 'op-t2')
    store.reserveRemoteHandOff({
      mailId: 'handoff-mail-t1',
      groupId: group.id,
      messageId: t1Msg.id,
      requestId: 'ask-t1'
    })
    store.reserveRemoteHandOff({
      mailId: 'handoff-mail-t2',
      groupId: group.id,
      messageId: t2Msg.id,
      requestId: 'ask-t2'
    })
    store.reserveReplyIntent({
      sessionId: 'bot-group-member-main',
      turnId: 'turn-main',
      groupId: group.id,
      threadId: undefined,
      after: mainMsg.sequence,
      reply: 1000,
      endedAt: 100
    })
    store.reserveReplyIntent({
      sessionId: 'bot-group-member-t1-scout',
      turnId: 'turn-t1',
      groupId: group.id,
      threadId: 'bot-group-thread-1',
      after: t1Msg.sequence,
      reply: 1001,
      endedAt: 300
    })
    store.reserveReplyIntent({
      sessionId: 'bot-group-member-t2-scout',
      turnId: 'turn-t2',
      groupId: group.id,
      threadId: 'bot-group-thread-2',
      after: t2Msg.sequence,
      reply: 1002,
      endedAt: 200
    })
    db.db
      .prepare(
        `INSERT INTO bot_group_posted_replies(operation_id, message_id, group_id, thread_id, after_sequence, reply_order)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run('op-t1', t1Msg.id, group.id, 'bot-group-thread-1', t1Msg.sequence, 1001)
    db.db
      .prepare(
        `INSERT INTO bot_group_posted_replies(operation_id, message_id, group_id, thread_id, after_sequence, reply_order)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run('op-t2', t2Msg.id, group.id, 'bot-group-thread-2', t2Msg.sequence, 1002)

    // Seed unread room mail for both thread-1 and thread-2 remote asks.
    const roomAddr = botGroupRoomMailAddress(group.id)
    const mailT1 = db.messages.insertMessage({
      from: 'remote:env-mac',
      to: roomAddr,
      subject: 'Re: t1',
      body: 'answer t1',
      threadId: 'ask-t1'
    })
    const mailT2 = db.messages.insertMessage({
      from: 'remote:env-mac',
      to: roomAddr,
      subject: 'Re: t2',
      body: 'answer t2',
      threadId: 'ask-t2'
    })

    // Seed in-memory runtime caches for thread-1 and main room.
    groups.mailTurnChecks.set('op-t1', { state: 'open', at: 1 })
    groups.mailTurnChecks.set('op-main', { state: 'open', at: 1 })
    heldGroupMail.set(
      db,
      new Map([
        ['bot-group-member-t1-scout', new Set(['h1'])],
        ['bot-group-member-main', new Set(['h2'])]
      ])
    )

    const updated = await deleteBotGroupThread(groups, {
      groupId: group.id,
      threadId: 'bot-group-thread-1'
    })

    // Group record preserves revision, remoteMembers, main members, and thread-2 only.
    expect(updated.revision).toBe(4)
    expect(updated.remoteMembers).toEqual([REMOTE_MEMBER])
    expect(updated.threads?.map((thread) => thread.id)).toEqual(['bot-group-thread-2'])
    expect(store.get(group.id).threads?.map((thread) => thread.id)).toEqual(['bot-group-thread-2'])

    // Messages: thread-1 gone, main and thread-2 intact.
    expect(store.roomMessages(group.id, 'bot-group-thread-1', 40)).toEqual([])
    expect(store.roomMessages(group.id, undefined, 40).map((m) => m.id)).toEqual(['msg-main'])
    expect(store.roomMessages(group.id, 'bot-group-thread-2', 40).map((m) => m.id)).toEqual([
      'msg-t2'
    ])

    // Auxiliary tables: thread-1 gone, main & thread-2 intact.
    expect(store.operationMessage('op-t1')).toBeNull()
    expect(store.operationMessage('op-main')?.id).toBe('msg-main')
    expect(store.operationMessage('op-t2')?.id).toBe('msg-t2')
    expect(store.pendingContext('op-t1')).toBeNull()
    expect(store.pendingContext('op-main')).toBe('ctx-main')
    expect(store.pendingContext('op-t2')).toBe('ctx-t2')
    expect(store.workerOperation('dispatch-t1')).toBeNull()
    expect(store.workerOperation('dispatch-main')).toBe('op-main')
    expect(store.workerOperation('dispatch-t2')).toBe('op-t2')
    expect(store.peerMailOperation('peer-t1')).toBeNull()
    expect(store.peerMailOperation('peer-main')).toBe('op-main')
    expect(store.peerMailOperation('peer-t2')).toBe('op-t2')
    expect(store.remoteAskMessage('ask-t1')).toBeNull()
    expect(store.remoteAskMessage('ask-t2')?.id).toBe('msg-t2')
    expect(store.hasRemoteHandOff('handoff-mail-t1')).toBe(false)
    expect(store.hasRemoteHandOff('handoff-mail-t2')).toBe(true)
    expect(store.roomReplies.latestBotGroupReplyId(group.id, 'bot-group-thread-1')).toBe(0)
    expect(store.roomReplies.latestBotGroupReplyId(group.id, 'bot-group-thread-2')).toBeGreaterThan(
      0
    )
    expect(store.pendingReplyIntents(0).map((intent) => intent.turnId)).toEqual([
      'turn-main',
      'turn-t2'
    ])

    // Unread room mail for deleted ask marked read; thread-2's ask mail stays unread.
    expect(db.inbox.getMessageById(mailT1.id)?.read).toBe(1)
    expect(db.inbox.getMessageById(mailT2.id)?.read).toBe(0)

    // Sidebar order preserved, latest recomputed to thread-2's finished reply.
    const listed = store.listing().find((entry) => entry.id === group.id)!
    expect(listed.sidebarOrder).toBe(7)
    expect(listed.latest).toEqual({ authorName: 'Scout', text: 'Thread 2 reply', at: 500 })

    // In-memory runtime state cleared for thread-1 only.
    expect(groups.mailTurnChecks.has('op-t1')).toBe(false)
    expect(groups.mailTurnChecks.has('op-main')).toBe(true)
    expect(heldGroupMail.get(db)?.has('bot-group-member-t1-scout')).toBe(false)
    expect(heldGroupMail.get(db)?.has('bot-group-member-main')).toBe(true)

    // Member sessions closed, host tab closed, and group change broadcast.
    expect(closeSpy.mock.calls.map(([, member]) => member.sessionId)).toEqual([
      'bot-group-member-t1-scout',
      'bot-group-member-t1-writer'
    ])
    expect(applyLayoutCommand).toHaveBeenCalledTimes(1)
    expect(applyLayoutCommand).toHaveBeenCalledWith({
      type: 'closeTabs',
      workspace,
      tabIds: ['tab-t1'],
      force: true
    })
    expect(changed).toHaveBeenCalledWith([group.id])
  })

  it('opens the main room tab before closing the thread tab when the thread is the sole open host tab', async () => {
    vi.spyOn(botMailChat, 'closeMemberChatWithOutcome').mockResolvedValue({
      stopped: true,
      closeAttempted: true
    })
    const commands: { type: string; botGroupId?: string; tabIds?: string[] }[] = []
    const base = room('group-sole-tab')
    const workspace = folderWorkspaceKey(base.folderWorkspaceId)
    const { groups, store } = setup({
      parts: {
        sessions: {
          getWorkspaceSessionForWorktree: () => ({
            unifiedTabs: {
              [workspace]: [
                { id: 'tab-only-thread', contentType: 'room', entityId: 'bot-group-thread-sole' }
              ]
            }
          })
        },
        layout: {
          applyLayoutCommand: async (command: {
            type: string
            botGroupId?: string
            tabIds?: string[]
          }) => {
            commands.push(command)
            return { ok: true }
          }
        }
      }
    })
    store.put({
      ...base,
      threads: [
        {
          id: 'bot-group-thread-sole',
          createdAt: 10,
          members: [{ botId: 'scout', sessionId: 'bot-group-member-sole' }]
        }
      ]
    })

    await deleteBotGroupThread(groups, {
      groupId: base.id,
      threadId: 'bot-group-thread-sole'
    })

    expect(commands).toEqual([
      expect.objectContaining({ type: 'openRoomTab', workspace, botGroupId: base.id }),
      { type: 'closeTabs', workspace, tabIds: ['tab-only-thread'], force: true }
    ])
  })

  it('writes no orphan message or reply intent when a running turn finishes after thread deletion', async () => {
    vi.spyOn(botMailChat, 'closeMemberChatWithOutcome').mockResolvedValue({
      stopped: true,
      closeAttempted: true
    })
    const memberSessionId = 'bot-group-member-inflight'
    const base = room('group-inflight')
    const { groups, store } = setup({
      parts: {
        chatHost: { ensureStructuredAgentSessionHost: async () => {} }
      }
    })
    store.put({
      ...base,
      threads: [
        {
          id: 'bot-group-thread-inflight',
          createdAt: 10,
          members: [{ botId: 'scout', sessionId: memberSessionId }]
        }
      ]
    })
    store.append(
      {
        id: 'msg-main-keep',
        groupId: base.id,
        author: { kind: 'owner' },
        text: 'Main stays',
        createdAt: 100,
        turns: []
      },
      new Map(),
      (m) => m.text
    )
    store.append(
      {
        id: 'msg-thread-inflight',
        groupId: base.id,
        threadId: 'bot-group-thread-inflight',
        author: { kind: 'owner' },
        text: 'Working on it',
        createdAt: 200,
        turns: [makeTurn(memberSessionId, 'op-inflight')]
      },
      new Map([['op-inflight', 'ctx-inflight']]),
      (m) => m.text
    )

    const items: AgentJournalRenderItem[] = [
      {
        itemId: agentJournalSubmissionKey('op-inflight'),
        revision: 1,
        sequence: 1,
        observedAt: 201,
        turnScope: { kind: 'turn', turnItemId: 'turn-inflight' },
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Working on it' }] }
      },
      {
        itemId: 'turn-inflight',
        revision: 1,
        sequence: 2,
        observedAt: 205,
        turnScope: { kind: 'turn', turnItemId: 'turn-inflight' },
        body: {
          kind: 'turn',
          turnId: 'turn-inflight',
          state: 'completed',
          outcome: 'success',
          userItemId: agentJournalSubmissionKey('op-inflight'),
          startedAt: 201,
          completedAt: 205
        }
      },
      {
        itemId: 'reply-inflight',
        revision: 1,
        sequence: 3,
        observedAt: 205,
        turnScope: { kind: 'turn', turnItemId: 'turn-inflight' },
        body: {
          kind: 'message',
          role: 'assistant',
          blocks: [{ type: 'text', text: 'Late thread reply' }]
        }
      }
    ]
    const submissions = [
      journalSubmission({
        clientMessageId: 'op-inflight',
        answeredInTurn: { turnItemId: 'turn-inflight', via: 'start' }
      })
    ]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow host stub supplies only journalReads, publishBackgroundTasks, and store lookups used during thread deletion and reply settling.
    setStructuredAgentSessionHost({
      deps: {
        store: { getRecord: () => null, getConversation: () => null, listConversations: () => [] }
      },
      publishBackgroundTasks: () => {},
      journalReads: async () => ({
        operationWindow: async () => ({ snapshot: { items, submissions }, complete: true })
      })
    } as never)

    // Case 1: turn reserves a reply intent before delete, then settles after delete finishes.
    let releasePlaced!: () => void
    const placed = new Promise<void>((resolve) => {
      releasePlaced = resolve
    })
    const inflightReply = noteBotGroupMemberReply(
      groups.runtime,
      memberSessionId,
      'turn-inflight',
      undefined,
      placed
    )
    await vi.waitFor(() => {
      expect(store.pendingReplyIntents(0)).toHaveLength(1)
    })

    await deleteBotGroupThread(groups, {
      groupId: base.id,
      threadId: 'bot-group-thread-inflight'
    })
    releasePlaced()
    await inflightReply

    // Case 2: another turn finishes after the thread is already deleted.
    await noteBotGroupMemberReply(groups.runtime, memberSessionId, 'turn-after-delete')

    expect(store.roomMessages(base.id, 'bot-group-thread-inflight', 40)).toEqual([])
    expect(store.roomMessages(base.id, undefined, 40).map((m) => m.id)).toEqual(['msg-main-keep'])
    expect(store.pendingReplyIntents(0)).toEqual([])
    expect(store.listing().find((entry) => entry.id === base.id)?.latest).toEqual({
      authorName: null,
      text: 'Main stays',
      at: 100
    })
  })

  it('settles a late remote answer to a deleted thread ask cleanly without lingering unread mail', async () => {
    vi.spyOn(botMailChat, 'closeMemberChatWithOutcome').mockResolvedValue({
      stopped: true,
      closeAttempted: true
    })
    const base = room('group-late-remote')
    const { db, groups, store } = setup()
    store.put({
      ...base,
      remoteMembers: [REMOTE_MEMBER],
      threads: [
        {
          id: 'bot-group-thread-remote',
          createdAt: 10,
          members: [{ botId: 'scout', sessionId: 'bot-group-member-remote-t' }]
        }
      ]
    })
    store.append(
      {
        id: 'msg-main-remote',
        groupId: base.id,
        author: { kind: 'owner' },
        text: 'Main prompt',
        createdAt: 100,
        turns: []
      },
      new Map(),
      (m) => m.text
    )
    store.append(
      {
        id: 'msg-thread-remote',
        groupId: base.id,
        threadId: 'bot-group-thread-remote',
        author: { kind: 'owner' },
        text: 'Ask remote bot',
        createdAt: 200,
        turns: [],
        remoteAsks: [{ ...REMOTE_MEMBER, requestId: 'ask-deleted-later', state: 'sent' }]
      },
      new Map(),
      (m) => m.text
    )

    await deleteBotGroupThread(groups, {
      groupId: base.id,
      threadId: 'bot-group-thread-remote'
    })

    const roomAddr = botGroupRoomMailAddress(base.id)
    const lateMail = db.messages.insertMessage({
      from: 'remote:env-mac',
      to: roomAddr,
      subject: 'Re: Ask remote bot',
      body: 'Answer arriving after thread deletion',
      threadId: 'ask-deleted-later'
    })
    expect(db.inbox.getMessageById(lateMail.id)?.read).toBe(0)

    remoteRoomMailArrived(groups, base.id)

    expect(db.inbox.getMessageById(lateMail.id)?.read).toBe(1)
    expect(db.botGroups.mail.listUnreadBotGroupRoomMail(roomAddr)).toEqual([])
    expect(store.roomMessages(base.id, 'bot-group-thread-remote', 40)).toEqual([])
    expect(store.roomMessages(base.id, undefined, 40).map((m) => m.id)).toEqual(['msg-main-remote'])
    expect(store.listing().find((entry) => entry.id === base.id)?.latest).toEqual({
      authorName: null,
      text: 'Main prompt',
      at: 100
    })
  })

  it('clears sidebar latest to empty and omits threads when the last thread is deleted and main room has no messages', async () => {
    vi.spyOn(botMailChat, 'closeMemberChatWithOutcome').mockResolvedValue({
      stopped: true,
      closeAttempted: true
    })
    const { groups, store } = setup()
    const group: BotGroup = {
      ...room('group-empty-main'),
      threads: [
        {
          id: 'bot-group-thread-only',
          createdAt: 10,
          members: [{ botId: 'scout', sessionId: 'bot-group-member-only' }]
        }
      ]
    }
    store.put(group)
    store.setSidebarOrder(group.id, 2)
    store.append(
      {
        id: 'only-msg',
        groupId: group.id,
        threadId: 'bot-group-thread-only',
        author: { kind: 'owner' },
        text: 'Only in thread',
        createdAt: 123,
        turns: []
      },
      new Map(),
      (m) => m.text
    )
    expect(store.listing()[0]?.latest?.text).toBe('Only in thread')

    const updated = await deleteBotGroupThread(groups, {
      groupId: group.id,
      threadId: 'bot-group-thread-only'
    })
    expect(updated.threads).toBeUndefined()
    const listed = store.listing()[0]!
    expect(listed.sidebarOrder).toBe(2)
    expect(listed.latest).toBeUndefined()
  })

  it('rejects deleting the main group room, unknown threadId, or unknown groupId without mutating state', async () => {
    const closeSpy = vi.spyOn(botMailChat, 'closeMemberChatWithOutcome').mockResolvedValue({
      stopped: true,
      closeAttempted: true
    })
    const { groups, store } = setup()
    const group: BotGroup = {
      ...room('group-guard'),
      threads: [
        {
          id: 'bot-group-thread-keep',
          createdAt: 1,
          members: [{ botId: 'scout', sessionId: 'bot-group-member-keep' }]
        }
      ]
    }
    store.put(group)

    await expect(
      deleteBotGroupThread(groups, { groupId: group.id, threadId: group.id })
    ).rejects.toMatchObject({
      name: 'BotFailureError',
      data: { botFailure: { code: 'groupMainRoomCannotDelete' } }
    })
    await expect(
      deleteBotGroupThread(groups, { groupId: group.id, threadId: 'bot-group-thread-missing' })
    ).rejects.toMatchObject({
      name: 'BotFailureError',
      data: { botFailure: { code: 'groupThreadGone' } }
    })
    await expect(
      deleteBotGroupThread(groups, { groupId: 'no-such-group', threadId: 'bot-group-thread-keep' })
    ).rejects.toThrow('Group not found.')

    expect(store.get(group.id).threads?.map((t) => t.id)).toEqual(['bot-group-thread-keep'])
    expect(closeSpy).not.toHaveBeenCalled()
  })

  it('refuses deletion when an orchestration dispatch still waits on a session in the thread', async () => {
    const closeSpy = vi.spyOn(botMailChat, 'closeMemberChatWithOutcome').mockResolvedValue({
      stopped: true,
      closeAttempted: true
    })
    const { db, groups, store } = setup()
    const memberSessionId = 'bot-group-member-busy'
    const group: BotGroup = {
      ...room('group-owed'),
      threads: [
        {
          id: 'bot-group-thread-busy',
          createdAt: 1,
          members: [{ botId: 'scout', sessionId: memberSessionId }]
        }
      ]
    }
    store.put(group)
    const run = db.runs.createRun({
      objective: 'Wait',
      coordinatorHandle: 'term_c',
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: null
    })
    const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 1,
      taskSpec: 'waiting',
      taskRunId: run.id,
      startOptions: {}
    })
    db.db
      .prepare('UPDATE dispatch_contexts SET assignee_orca_session_id = ? WHERE id = ?')
      .run(memberSessionId, dispatch.id)

    await expect(
      deleteBotGroupThread(groups, {
        groupId: group.id,
        threadId: 'bot-group-thread-busy'
      })
    ).rejects.toThrow(BotFailureError)
    await expect(
      deleteBotGroupThread(groups, {
        groupId: group.id,
        threadId: 'bot-group-thread-busy'
      })
    ).rejects.toMatchObject({
      data: { botFailure: { code: 'groupThreadWorkerOwed' } }
    })
    expect(store.get(group.id).threads?.map((t) => t.id)).toEqual(['bot-group-thread-busy'])
    expect(closeSpy).not.toHaveBeenCalled()

    // Also test host-reported open dispatch on a formerSessionId.
    db.db.prepare("UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?").run(dispatch.id)
    const formerSessionId = 'bot-group-member-former-busy'
    store.put({
      ...group,
      threads: [
        {
          id: 'bot-group-thread-busy',
          createdAt: 1,
          members: [{ botId: 'scout', sessionId: memberSessionId }],
          formerSessionIds: [formerSessionId]
        }
      ]
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow host stub supplies only store record lookups and hasOpenDispatch checked by the guard.
    setStructuredAgentSessionHost({
      deps: {
        store: {
          getRecord: (id: string) => (id === formerSessionId ? { sessionId: id } : null),
          getConversation: (id: string) => (id === formerSessionId ? { sessionId: id } : null),
          listConversations: () => []
        },
        hasOpenDispatch: (record: { sessionId: string }) => record.sessionId === formerSessionId
      }
    } as never)

    await expect(
      deleteBotGroupThread(groups, {
        groupId: group.id,
        threadId: 'bot-group-thread-busy'
      })
    ).rejects.toMatchObject({
      data: { botFailure: { code: 'groupThreadWorkerOwed' } }
    })
    expect(closeSpy).not.toHaveBeenCalled()
  })

  it('aborts thread deletion and preserves rows when the active-dispatch DB check fails', async () => {
    const closeSpy = vi
      .spyOn(botMailChat, 'closeMemberChatWithOutcome')
      .mockResolvedValue({ stopped: true, closeAttempted: true })
    const { db, groups, store } = setup()
    const memberSessionId = 'bot-group-member-db-err'
    const threadId = 'bot-group-thread-db-err'
    const group: BotGroup = {
      ...room('group-db-err'),
      threads: [
        { id: threadId, createdAt: 1, members: [{ botId: 'scout', sessionId: memberSessionId }] }
      ]
    }
    store.put(group)
    store.append(
      {
        id: 'msg-db-err',
        groupId: group.id,
        threadId,
        author: { kind: 'owner' },
        text: 'Must stay intact',
        createdAt: 100,
        turns: [makeTurn(memberSessionId, 'op-db-err')]
      },
      new Map([['op-db-err', 'ctx-db-err']]),
      (m) => m.text
    )
    const originalPrepare = db.db.prepare.bind(db.db)
    vi.spyOn(db.db, 'prepare').mockImplementation(((sql: string) => {
      if (sql.includes('dispatch_contexts')) {
        throw new Error('SQLITE_CORRUPT: dispatch_contexts unreadable')
      }
      return originalPrepare(sql)
    }) as typeof db.db.prepare)

    await expect(deleteBotGroupThread(groups, { groupId: group.id, threadId })).rejects.toThrow(
      'SQLITE_CORRUPT: dispatch_contexts unreadable'
    )
    expect(store.get(group.id).threads?.map((t) => t.id)).toEqual([threadId])
    expect(store.roomMessages(group.id, threadId, 40).map((m) => m.id)).toEqual(['msg-db-err'])
    expect(closeSpy).not.toHaveBeenCalled()
  })

  it('serves bots.groups.deleteThread RPC for human owners and refuses non-owner callers', async () => {
    vi.spyOn(botMailChat, 'closeMemberChatWithOutcome').mockResolvedValue({
      stopped: true,
      closeAttempted: true
    })
    // Avoid dynamically loading unrelated bot subsystems (Slack/Telegram/Lark/etc.) inside the RPC unit test.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: BOT_GROUP_METHODS only reads runtimeBotGroups from the loaded subsystems slot.
    vi.spyOn(botSubsystemsSlot, 'loadBotSubsystems').mockResolvedValue({
      runtimeBotGroups
    } as never)
    const method = BOT_GROUP_METHODS.find((entry) => entry.name === 'bots.groups.deleteThread')!
    expect(method).toBeDefined()
    expect(() => method.params.parse({ groupId: 'g', threadId: '' })).toThrow()

    const { groups, store } = setup({
      bots: {
        records: {
          enabled: () => true,
          assertEnabled: () => {},
          list: () => [{ id: 'scout', name: 'Scout' }]
        }
      }
    })
    store.put({
      ...room('group-rpc'),
      threads: [
        {
          id: 'bot-group-thread-rpc',
          createdAt: 1,
          members: [{ botId: 'scout', sessionId: 'bot-group-member-rpc' }]
        }
      ]
    })

    await expect(
      method.handler(
        method.params.parse({ groupId: 'group-rpc', threadId: 'bot-group-thread-rpc' }),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RPC test supplies only runtime and caller checked by the handler.
        { runtime: groups.runtime, caller: { kind: 'agent' } } as never
      )
    ).rejects.toThrow('Use the group chat as its human owner.')

    const result = await method.handler(
      method.params.parse({ groupId: 'group-rpc', threadId: 'bot-group-thread-rpc' }),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RPC test supplies only runtime and caller checked by the handler.
      { runtime: groups.runtime, caller: { kind: 'desktop' } } as never
    )
    expect(result).toEqual({
      group: expect.objectContaining({ id: 'group-rpc' })
    })
    expect((result as { group: BotGroup }).group.threads).toBeUndefined()
  })
})
