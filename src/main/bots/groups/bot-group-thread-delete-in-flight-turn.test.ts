import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BotGroupRemoteMember, BotGroupTurn } from '#shared/bots/groups/bot-group'
import { botGroupRoomMailAddress } from '#shared/bots/groups/bot-group-room-mail'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { QueuedMessageAdmissionUnavailableError } from '../../native-chat/agent-session-journal/queued-messages/queued-message-consume-error'
import * as structuredClose from '../../runtime/agent-session/lifecycle/structured-agent-session-close'
import * as botMailChat from '../chats/bot-mail-chat'
import * as botSideChatHandover from '../runs/bot-side-chat-handover'
import { deliverTurn } from './bot-group-delivery'
import { deleteBotGroupThread } from './bot-group-membership'
import { remoteRoomMailArrived } from './bot-group-remote-answers'
import { assertBotGroupQueuedMessageAllowed } from './bot-group-runtime'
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

function makeTurn(sessionId: string, operationId: string): BotGroupTurn {
  return {
    operationId,
    botId: 'scout',
    botName: 'Scout',
    avatar: null,
    agent: 'claude',
    sessionId
  }
}

function setupInFlightTurnDelete(tag: string) {
  const memberSessionId = `bot-group-member-${tag}`
  const threadId = `bot-group-thread-${tag}`
  const operationId = `op-${tag}`
  const messageId = `msg-${tag}`
  const base = room(`group-${tag}`)
  const send = vi.fn(async () => ({
    ok: true as const,
    value: {
      clientMessageId: operationId,
      queued: { messageId: operationId, state: 'waiting' as const }
    }
  }))
  const { groups, store } = setup({
    bots: {
      records: {
        departures: { leaving: () => new Set<string>(), turnsAway: () => {} },
        enabled: () => true,
        assertEnabled: () => {},
        list: () => [{ id: 'scout', name: 'Scout', hostId: 'local', folderWorkspaceId: 'fw-scout' }]
      }
    },
    parts: { chatHost: { ensureStructuredAgentSessionHost: async () => {} } }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow host stub exercises queued admission and send during in-flight thread deletion.
  setStructuredAgentSessionHost({
    deps: {
      store: {
        getRecord: () => null,
        getConversation: (id: string) =>
          id === memberSessionId
            ? { sessionId: id, location: { workspaceId: folderWorkspaceKey('fw-scout') } }
            : null,
        listConversations: () => [],
        requireWritableRecord: () => ({ lease: { runtimeFence: 1 } })
      },
      adapter: {},
      agents: { capabilities: () => ({}) }
    },
    hasSession: () => true,
    mayHaveRunningTurn: () => false,
    reads: { agentStarting: () => false, startWindingDown: () => false },
    tabs: { isSessionTabVisible: () => false },
    journalReads: async () => ({
      operationSent: async () => false,
      runningRequest: async () => null
    }),
    send,
    waitForSendSettlement: vi.fn(),
    publishBackgroundTasks: () => {}
  } as never)
  store.put({
    ...base,
    threads: [
      { id: threadId, createdAt: 10, members: [{ botId: 'scout', sessionId: memberSessionId }] }
    ]
  })
  const message = store.append(
    {
      id: messageId,
      groupId: base.id,
      threadId,
      author: { kind: 'owner' },
      text: `Prompt ${tag}`,
      createdAt: 200,
      turns: [makeTurn(memberSessionId, operationId)]
    },
    new Map([[operationId, `ctx-${tag}`]]),
    (m) => m.text
  )
  return { base, groups, store, message, memberSessionId, threadId, operationId, messageId, send }
}

afterEach(() => {
  setStructuredAgentSessionHost(null)
  vi.restoreAllMocks()
})

describe('deleteBotGroupThread (in-flight pending turn deferral)', () => {
  it('keeps a pending turn pending during in-flight thread deletion and delivers it after rollback', async () => {
    const {
      base,
      groups,
      store,
      message,
      memberSessionId,
      threadId,
      operationId,
      messageId,
      send
    } = setupInFlightTurnDelete('rollback-turn')
    let releaseClose!: () => void
    vi.spyOn(structuredClose, 'closeStructuredAgentSessionChild').mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseClose = () =>
            resolve({
              stopped: false,
              closeAttempted: true,
              reason: 'provider child exit was not proven'
            })
        })
    )

    const deleting = deleteBotGroupThread(groups, { groupId: base.id, threadId })
    await vi.waitFor(() => {
      expect(groups.isDeletingThread(base.id, threadId)).toBe(true)
    })

    expect(() =>
      assertBotGroupQueuedMessageAllowed(groups.runtime, memberSessionId, operationId)
    ).toThrow(QueuedMessageAdmissionUnavailableError)
    expect(store.message(messageId)?.turns[0]?.error).toBeUndefined()

    const delivering = deliverTurn(groups, message, message.turns[0]!)
    await Promise.resolve()
    expect(send).not.toHaveBeenCalled()
    expect(store.pendingContext(operationId)).toBe('ctx-rollback-turn')
    expect(store.message(messageId)?.turns[0]?.error).toBeUndefined()

    releaseClose()
    await expect(deleting).rejects.toMatchObject({
      name: 'BotFailureError',
      data: { botFailure: { code: 'groupThreadCloseFailed' } }
    })
    expect(await delivering).toEqual(expect.any(String))
    expect(send).toHaveBeenCalledTimes(1)
    expect(store.message(messageId)?.turns[0]?.error).toBeUndefined()
    expect(store.pendingContext(operationId)).toBeNull()
  })

  it('aborts a waiting pending turn cleanly without sending when an in-flight thread deletion commits', async () => {
    vi.spyOn(botSideChatHandover, 'handOverBotChatToHome').mockResolvedValue({
      handedOver: false,
      targetSessionId: null,
      notified: false
    })
    const { base, groups, store, message, threadId, send } = setupInFlightTurnDelete('commit-turn')
    let releaseClose!: () => void
    vi.spyOn(structuredClose, 'closeStructuredAgentSessionChild').mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseClose = () => resolve({ stopped: true, closeAttempted: true })
        })
    )

    const deleting = deleteBotGroupThread(groups, { groupId: base.id, threadId })
    await vi.waitFor(() => {
      expect(groups.isDeletingThread(base.id, threadId)).toBe(true)
    })

    const delivering = deliverTurn(groups, message, message.turns[0]!)
    await Promise.resolve()
    expect(send).not.toHaveBeenCalled()

    releaseClose()
    await deleting
    await expect(delivering).resolves.toBeUndefined()
    expect(send).not.toHaveBeenCalled()
    expect(store.roomMessages(base.id, threadId, 40)).toEqual([])
    expect(store.pendingReplyIntents(0)).toEqual([])
  })

  it('keeps committed thread deletion resolved and runs remaining post-commit steps when mail retirement or tab cleanup fails', async () => {
    vi.spyOn(botMailChat, 'closeMemberChatWithOutcome').mockResolvedValue({
      stopped: true,
      closeAttempted: true
    })
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const revoked: string[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow host stub records publishBackgroundTasks calls during revocation.
    setStructuredAgentSessionHost({
      deps: {
        store: {
          getRecord: () => null,
          getConversation: (id: string) =>
            id === 'bot-group-member-post-1' || id === 'bot-group-member-post-2'
              ? { sessionId: id, location: { workspaceId: folderWorkspaceKey('fw-scout') } }
              : null,
          listConversations: () => []
        }
      },
      hasSession: () => false,
      reads: { agentStarting: () => false, startWindingDown: () => false },
      tabs: { isSessionTabVisible: () => false },
      publishBackgroundTasks: (sessionId: string) => {
        revoked.push(sessionId)
      }
    } as never)

    const changed = vi.fn()
    const applyLayoutCommand = vi.fn(async () => ({ ok: true }))
    const base = room('group-post-commit')
    const workspace = folderWorkspaceKey(base.folderWorkspaceId)
    let failSessionLookup = false
    const { db, groups, store } = setup({
      bots: { notifyBotGroupsChanged: changed },
      parts: {
        sessions: {
          getWorkspaceSessionForWorktree: () => {
            if (failSessionLookup) {
              throw new Error('SQLITE_BUSY: workspace session lookup locked')
            }
            return {
              unifiedTabs: {
                [workspace]: [
                  { id: 'tab-main', contentType: 'room', entityId: base.id },
                  { id: 'tab-t1', contentType: 'room', entityId: 'bot-group-thread-post-1' },
                  { id: 'tab-t2', contentType: 'room', entityId: 'bot-group-thread-post-2' }
                ]
              }
            }
          }
        },
        layout: { applyLayoutCommand }
      }
    })
    store.put({
      ...base,
      remoteMembers: [REMOTE_MEMBER],
      threads: [
        {
          id: 'bot-group-thread-post-1',
          createdAt: 10,
          members: [{ botId: 'scout', sessionId: 'bot-group-member-post-1' }]
        },
        {
          id: 'bot-group-thread-post-2',
          createdAt: 20,
          members: [{ botId: 'scout', sessionId: 'bot-group-member-post-2' }]
        }
      ]
    })
    store.append(
      {
        id: 'msg-post-1',
        groupId: base.id,
        threadId: 'bot-group-thread-post-1',
        author: { kind: 'owner' },
        text: 'Ask remote in thread 1',
        createdAt: 100,
        turns: [makeTurn('bot-group-member-post-1', 'op-post-1')],
        remoteAsks: [{ ...REMOTE_MEMBER, requestId: 'ask-post-1', state: 'sent' }]
      },
      new Map([['op-post-1', 'ctx-post-1']]),
      (m) => m.text
    )
    const roomAddr = botGroupRoomMailAddress(base.id)
    const unreadMail = db.messages.insertMessage({
      from: 'remote:env-mac',
      to: roomAddr,
      subject: 'Re: thread 1',
      body: 'late answer',
      threadId: 'ask-post-1'
    })

    // Case 1: inbox.markAsRead throws SQLITE_BUSY after store.deleteThread commits.
    const markAsReadSpy = vi.spyOn(db.inbox, 'markAsRead').mockImplementationOnce(() => {
      throw new Error('SQLITE_BUSY: database is locked')
    })

    const afterFirst = await deleteBotGroupThread(groups, {
      groupId: base.id,
      threadId: 'bot-group-thread-post-1'
    })

    expect(afterFirst.threads?.map((thread) => thread.id)).toEqual(['bot-group-thread-post-2'])
    expect(store.get(base.id).threads?.map((thread) => thread.id)).toEqual([
      'bot-group-thread-post-2'
    ])
    expect(revoked).toEqual(['bot-group-member-post-1'])
    expect(changed).toHaveBeenCalledWith([base.id])
    expect(applyLayoutCommand).toHaveBeenCalledWith({
      type: 'closeTabs',
      workspace,
      tabIds: ['tab-t1'],
      force: true
    })
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('retiring deleted thread mail failed'),
      expect.objectContaining({ message: 'SQLITE_BUSY: database is locked' })
    )

    // Unread mail for the deleted ask stays unread after the busy failure, then settles on arrival/startup.
    expect(db.inbox.getMessageById(unreadMail.id)?.read).toBe(0)
    markAsReadSpy.mockRestore()
    remoteRoomMailArrived(groups, base.id)
    expect(db.inbox.getMessageById(unreadMail.id)?.read).toBe(1)

    // Case 2: closeGroupRoomTabs throws after store.deleteThread commits.
    revoked.length = 0
    changed.mockClear()
    warnSpy.mockClear()
    failSessionLookup = true

    const afterSecond = await deleteBotGroupThread(groups, {
      groupId: base.id,
      threadId: 'bot-group-thread-post-2'
    })

    expect(afterSecond.threads).toBeUndefined()
    expect(store.get(base.id).threads).toBeUndefined()
    expect(revoked).toEqual(['bot-group-member-post-2'])
    expect(changed).toHaveBeenCalledWith([base.id])
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('closing deleted thread tabs failed'),
      expect.objectContaining({ message: 'SQLITE_BUSY: workspace session lookup locked' })
    )
  })
})
