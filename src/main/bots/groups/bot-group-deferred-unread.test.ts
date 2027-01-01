import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import { botGroupRoomMailAddress } from '#shared/bots/groups/bot-group-room-mail'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { clearHostQuitPending, markHostQuitPending } from '../../host/host-shutdown-state'
import { WorkspaceViewers } from '../../runtime/sidebar-inputs/temporal/workspace-viewers'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { BotGroupStore } from './bot-group-store'
import {
  BotGroupDeferredUnread,
  finalizeRecoveredGroupReplyUnread,
  flushDeferredGroupUnreadIfSettled,
  recordDeferredGroupUnread
} from './bot-group-deferred-unread'
import { placeRemoteAnswers } from './bot-group-remote-answers'

const databases: OrchestrationDb[] = []
afterEach(() => {
  clearHostQuitPending()
  for (const database of databases.splice(0)) {
    database.close()
  }
})

function createDeferredUnreadHarness(
  options: {
    globalMode?: 'progress' | 'final-completion'
    groupMode?: BotGroup['notificationMode']
    aliceBotMode?: 'inherit' | 'progress' | 'final-completion'
  } = {}
) {
  const orchestration = new OrchestrationDb(':memory:')
  databases.push(orchestration)
  const store = new BotGroupStore(orchestration.db)
  const deferredUnread = new BotGroupDeferredUnread()
  const viewers = new WorkspaceViewers(() => 1_000)
  const markedUnread: { workspaceId: string; at: number }[] = []
  const bots = [
    {
      id: 'bot-alice',
      name: 'Alice',
      hostId: 'local' as const,
      avatar: null,
      agent: 'claude' as const,
      folderWorkspaceId: 'folder-alice',
      paused: false,
      notifications: {
        needsPermission: true,
        taskComplete: true,
        couldNotFinish: true,
        ...(options.aliceBotMode ? { multiAgentMode: options.aliceBotMode } : {})
      }
    },
    {
      id: 'bot-bob',
      name: 'Bob',
      hostId: 'local' as const,
      avatar: null,
      agent: 'claude' as const,
      folderWorkspaceId: 'folder-bob',
      paused: false,
      notifications: {
        needsPermission: true,
        taskComplete: true,
        couldNotFinish: true
      }
    }
  ]
  const runtime = {
    parts: {
      bots: {
        notifyBotGroupsChanged: vi.fn(),
        records: {
          assertEnabled: () => {},
          enabled: () => true,
          list: () => bots
        }
      },
      host: {
        requireStore: () => ({
          getSettings: () => ({
            notifications: {
              multiAgentNotificationMode: options.globalMode ?? 'final-completion'
            }
          }),
          getFolderWorkspace: () => ({
            id: 'home-group-1',
            projectGroupId: 'pg-1',
            name: 'Release Crew',
            folderPath: '/tmp/group-release',
            linkedTask: null,
            comment: '',
            isArchived: false,
            isUnread: false,
            isPinned: false,
            sortOrder: 0,
            lastActivityAt: 0,
            createdAt: 1,
            updatedAt: 1
          })
        })
      },
      orchestration: {
        getOrchestrationDb: () => orchestration,
        getExistingOrchestrationDb: () => orchestration
      },
      sidebar: {
        sidebarFacts: {
          workspaceViewers: viewers,
          sortStamps: {
            noteWorkspaceNews: (workspaceId: string, at: number) => {
              markedUnread.push({ workspaceId, at })
            }
          }
        }
      }
    },
    updateFolderWorkspace: vi.fn(async () => {})
  }
  const group: BotGroup = {
    id: 'group-1',
    name: 'Release Crew',
    hostId: 'local',
    revision: 1,
    folder: 'group-release',
    folderWorkspaceId: 'home-group-1',
    createdAt: 1,
    members: [
      { botId: 'bot-alice', sessionId: 'bot-group-member-alice' },
      { botId: 'bot-bob', sessionId: 'bot-group-member-bob' }
    ],
    replyMode: { kind: 'all' },
    ...(options.groupMode ? { notificationMode: options.groupMode } : {})
  }
  store.put(group)
  const groups = {
    runtime,
    db: orchestration,
    store,
    deferredUnread,
    ownsDatabase: () => !orchestration.isClosed
  }
  return { groups, group, orchestration, store, deferredUnread, viewers, markedUnread }
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

describe('bot group deferred unread lifecycle', () => {
  it('delivers deferred unread news when reply recovery settles a persisted intent', async () => {
    const { groups, group, markedUnread, viewers } = createDeferredUnreadHarness()
    const views = viewers.trackViews()
    const disposeSpy = vi.spyOn(views, 'dispose')
    groups.deferredUnread.parkIntent(42, {
      sessionId: 'bot-group-member-alice',
      botId: 'bot-alice',
      readSince: () => false,
      views
    })

    const flushed = finalizeRecoveredGroupReplyUnread(
      groups,
      {
        groupId: group.id,
        threadId: undefined,
        sessionId: 'bot-group-member-alice',
        turnId: 'turn-recovered-1',
        reply: 42,
        endedAt: 5_000,
        after: 0
      },
      { wokenCount: 0, hasReply: true },
      { isSessionWorking: () => false, hasSessionActiveChildWork: () => false }
    )
    expect(flushed).toBe(true)
    await flushMicrotasks()
    expect(markedUnread).toEqual([
      { workspaceId: folderWorkspaceKey(group.folderWorkspaceId), at: 5_000 }
    ])
    expect(disposeSpy).toHaveBeenCalledTimes(1)
  })

  it('flushes deferred unread once when a reserved handoff fails delivery and clears pending turns', async () => {
    const { groups, group, store, markedUnread } = createDeferredUnreadHarness()
    // Alice's reply reserved Bob's handoff turn (pending in SQLite).
    store.append(
      {
        id: 'handoff:op-alice:bot-bob',
        groupId: group.id,
        author: { kind: 'bot', id: 'bot-alice', name: 'Alice' },
        text: 'Alice asked Bob',
        createdAt: 10,
        turns: [
          {
            operationId: 'op-bob-handoff',
            botId: 'bot-bob',
            botName: 'Bob',
            avatar: null,
            agent: 'claude',
            sessionId: 'bot-group-member-bob'
          }
        ]
      },
      new Map([['op-bob-handoff', '[]']])
    )
    recordDeferredGroupUnread(groups, {
      groupId: group.id,
      threadId: undefined,
      folderWorkspaceId: group.folderWorkspaceId,
      at: 2_000,
      sessionId: 'bot-group-member-alice',
      botId: 'bot-alice'
    })

    // While Bob's reserved handoff is still pending, unread remains deferred.
    expect(
      flushDeferredGroupUnreadIfSettled(groups, group.id, undefined, {
        excludeSessionId: 'bot-group-member-alice',
        wokenCount: 1,
        isSessionWorking: () => false,
        hasSessionActiveChildWork: () => false
      })
    ).toBe(false)
    expect(markedUnread).toHaveLength(0)

    // Bob's delivery fails before admission and clears pending turns -> flush succeeds once.
    store.delivered(['op-bob-handoff'])
    expect(
      flushDeferredGroupUnreadIfSettled(groups, group.id, undefined, {
        excludeSessionId: 'bot-group-member-bob',
        isSessionWorking: () => false,
        hasSessionActiveChildWork: () => false
      })
    ).toBe(true)
    await flushMicrotasks()
    expect(markedUnread).toEqual([
      { workspaceId: folderWorkspaceKey(group.folderWorkspaceId), at: 2_000 }
    ])
    // Second flush is a no-op.
    expect(
      flushDeferredGroupUnreadIfSettled(groups, group.id, undefined, {
        isSessionWorking: () => false,
        hasSessionActiveChildWork: () => false
      })
    ).toBe(false)
  })

  it('holds unread while replying member has active child work and flushes once child work settles', async () => {
    const { groups, group, markedUnread } = createDeferredUnreadHarness()
    recordDeferredGroupUnread(groups, {
      groupId: group.id,
      threadId: undefined,
      folderWorkspaceId: group.folderWorkspaceId,
      at: 3_000,
      sessionId: 'bot-group-member-alice',
      botId: 'bot-alice'
    })

    expect(
      flushDeferredGroupUnreadIfSettled(groups, group.id, undefined, {
        excludeSessionId: 'bot-group-member-alice',
        isSessionWorking: () => false,
        hasSessionActiveChildWork: (id) => id === 'bot-group-member-alice'
      })
    ).toBe(false)
    expect(markedUnread).toHaveLength(0)

    expect(
      flushDeferredGroupUnreadIfSettled(groups, group.id, undefined, {
        excludeSessionId: 'bot-group-member-alice',
        isSessionWorking: () => false,
        hasSessionActiveChildWork: () => false
      })
    ).toBe(true)
    await flushMicrotasks()
    expect(markedUnread).toEqual([
      { workspaceId: folderWorkspaceKey(group.folderWorkspaceId), at: 3_000 }
    ])
  })

  it('retains suppressed remote answer unread news when a second ask later settles with NO_REPLY', async () => {
    const { groups, group, orchestration, store, markedUnread } = createDeferredUnreadHarness()
    const roomAddress = botGroupRoomMailAddress(group.id)
    const post = store.append({
      id: 'post-two-remote',
      groupId: group.id,
      author: { kind: 'owner' },
      text: 'Check staging',
      createdAt: 1_000,
      turns: [],
      remoteAsks: [
        {
          requestId: 'req-1',
          environmentId: 'env-1',
          botId: 'remote-a',
          chatSessionId: '55555555-5555-4555-8555-555555555551',
          computer: 'Host A',
          joinedAfter: 0,
          name: 'RemoteA',
          avatar: null,
          agent: 'claude',
          state: 'sent'
        },
        {
          requestId: 'req-2',
          environmentId: 'env-2',
          botId: 'remote-b',
          chatSessionId: '55555555-5555-4555-8555-555555555552',
          computer: 'Host B',
          joinedAfter: 0,
          name: 'RemoteB',
          avatar: null,
          agent: 'claude',
          state: 'sent'
        }
      ]
    })

    const insertRemoteReply = (
      envId: string,
      requestId: string,
      messageId: string,
      body: string
    ) => {
      const conversation = orchestration.peerMail.openHomePeerMailConversation({
        environmentId: envId,
        peerFingerprint: `fp-${envId}`,
        localParty: roomAddress,
        localPaneKey: null
      })
      orchestration.peerMail.insertPeerMailMessage({
        conversationId: conversation.conversation_id,
        remoteParty: `orca_session_id:${envId}`,
        message: {
          id: messageId,
          from: `Remote on ${envId}`,
          to: roomAddress,
          subject: 'Re: question',
          body,
          threadId: requestId,
          payload: JSON.stringify({ requestId, botAnswer: { answers: 'your question' } })
        }
      })
    }

    // 1. Ask #1 returns a meaningful answer while ask #2 is still outstanding -> suppressed & retained.
    insertRemoteReply('env-1', 'req-1', 'mail-ans-1', 'Staging looks healthy.')
    placeRemoteAnswers(groups, [store.message(post.id)!], true)
    await flushMicrotasks()
    expect(markedUnread).toHaveLength(0)
    expect(groups.deferredUnread.hasRoom(group.id, undefined)).toBe(true)

    // 2. Ask #2 returns NO_REPLY (`news: false`) -> flushes ask #1's deferred unread mark ONCE!
    insertRemoteReply('env-2', 'req-2', 'mail-ans-2', 'NO_REPLY')
    placeRemoteAnswers(groups, [store.message(post.id)!], true)
    await flushMicrotasks()
    expect(markedUnread).toHaveLength(1)
    expect(markedUnread[0].workspaceId).toBe(folderWorkspaceKey(group.folderWorkspaceId))
    expect(groups.deferredUnread.hasRoom(group.id, undefined)).toBe(false)
  })

  it('keeps view tracking active across a quit-veto window and suppresses unread when viewed during the veto', async () => {
    const { groups, group, viewers, markedUnread } = createDeferredUnreadHarness()
    const workspaceKey = folderWorkspaceKey(group.folderWorkspaceId)
    const views = viewers.trackViews()
    const disposeSpy = vi.spyOn(views, 'dispose')

    markHostQuitPending()
    recordDeferredGroupUnread(groups, {
      groupId: group.id,
      threadId: undefined,
      folderWorkspaceId: group.folderWorkspaceId,
      at: 6_000,
      sessionId: 'bot-group-member-alice',
      botId: 'bot-alice',
      readSince: () => false,
      views
    })

    // User opens the room on a phone and closes it during the veto window.
    const closePhone = viewers.openPhoneSession(workspaceKey)
    closePhone()
    expect(views.seen(workspaceKey)).toBe(true)

    // Quit is aborted and deferred settlement flushes -> sees the recorded visit, skips unread, disposes tracker.
    clearHostQuitPending()
    expect(
      flushDeferredGroupUnreadIfSettled(groups, group.id, undefined, {
        excludeSessionId: 'bot-group-member-alice',
        isSessionWorking: () => false,
        hasSessionActiveChildWork: () => false
      })
    ).toBe(true)
    await flushMicrotasks()
    expect(markedUnread).toHaveLength(0)
    expect(disposeSpy).toHaveBeenCalledTimes(1)
  })
})
