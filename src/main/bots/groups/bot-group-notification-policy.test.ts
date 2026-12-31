import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import type { MultiAgentNotificationMode } from '#shared/notifications/notification-settings-types'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { BotGroupStore } from './bot-group-store'
import {
  botGroupReplyHasActiveMentionHandoff,
  botGroupRoomHasActiveWork,
  effectiveGroupMultiAgentNotificationMode,
  shouldMarkGroupUnreadOnReply,
  type BotGroupNotificationCheckContext
} from './bot-group-notification-policy'

const databases: OrchestrationDb[] = []
afterEach(() => {
  for (const database of databases.splice(0)) {
    database.close()
  }
})

function setupGroup(
  options: {
    globalMode?: MultiAgentNotificationMode
    groupMode?: BotGroup['notificationMode']
    aliceBotMode?: 'inherit' | 'progress' | 'final-completion'
    activeSessions?: ReadonlySet<string>
  } = {}
) {
  const orchestration = new OrchestrationDb(':memory:')
  databases.push(orchestration)
  const store = new BotGroupStore(orchestration.db)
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
              multiAgentNotificationMode: options.globalMode ?? 'progress'
            }
          }),
          getFolderWorkspace: () => ({ lastActivityAt: 0 })
        })
      },
      orchestration: {
        getOrchestrationDb: () => orchestration,
        getExistingOrchestrationDb: () => orchestration
      },
      sidebar: { sidebarFacts: null }
    },
    updateFolderWorkspace: vi.fn(async () => {})
  }
  const group: BotGroup = {
    id: 'group-1',
    name: 'Crew',
    hostId: 'local',
    revision: 1,
    folder: 'group-crew',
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
  const groups: BotGroupNotificationCheckContext = {
    store,
    runtime
  }
  const isSessionWorking = (sessionId: string) => options.activeSessions?.has(sessionId) === true
  return { groups, group, orchestration, store, runtime, isSessionWorking }
}

describe('bot group notification mode policy and override persistence', () => {
  it('resolves per-group override ahead of global notification mode', () => {
    const inherited = setupGroup({ globalMode: 'final-completion' })
    expect(
      effectiveGroupMultiAgentNotificationMode(inherited.groups.runtime, inherited.group)
    ).toBe('final-completion')

    const forcedProgress = setupGroup({
      globalMode: 'final-completion',
      groupMode: 'progress'
    })
    expect(
      effectiveGroupMultiAgentNotificationMode(forcedProgress.groups.runtime, forcedProgress.group)
    ).toBe('progress')

    const forcedFinal = setupGroup({
      globalMode: 'progress',
      groupMode: 'final-completion'
    })
    expect(
      effectiveGroupMultiAgentNotificationMode(forcedFinal.groups.runtime, forcedFinal.group)
    ).toBe('final-completion')
  })

  it('persists and clears per-group notificationMode via BotGroupStore and schema', () => {
    const { group, store } = setupGroup({ globalMode: 'progress' })
    store.put({
      ...group,
      revision: group.revision + 1,
      notificationMode: 'final-completion'
    })
    expect(store.get(group.id).notificationMode).toBe('final-completion')

    const { notificationMode: _cleared, ...withoutOverride } = store.get(group.id)
    store.put({
      ...withoutOverride,
      revision: withoutOverride.revision + 1
    })
    expect(store.get(group.id).notificationMode).toBeUndefined()
  })

  it('suppresses intermediate unread marks while sibling turns, handoffs, or pending turns are active', () => {
    const { groups, group, store, isSessionWorking } = setupGroup({
      globalMode: 'final-completion',
      activeSessions: new Set(['bot-group-member-bob'])
    })
    // Sibling session is working -> active work suppresses unread.
    expect(
      botGroupRoomHasActiveWork(groups, group, undefined, {
        excludeSessionId: 'bot-group-member-alice',
        isSessionWorking
      })
    ).toBe(true)
    expect(
      shouldMarkGroupUnreadOnReply(groups, group, undefined, {
        excludeSessionId: 'bot-group-member-alice',
        isSessionWorking
      }).shouldMarkUnread
    ).toBe(false)

    // Hand-off just woke a sibling -> suppresses unread.
    expect(
      shouldMarkGroupUnreadOnReply(groups, group, undefined, {
        excludeSessionId: 'bot-group-member-alice',
        wokenCount: 1,
        isSessionWorking: () => false
      }).shouldMarkUnread
    ).toBe(false)

    // Pending undelivered turn for Bob in SQLite -> suppresses unread.
    store.append(
      {
        id: 'post-1',
        groupId: group.id,
        author: { kind: 'owner' },
        text: 'Discuss',
        createdAt: 10,
        turns: [
          {
            operationId: 'op-bob',
            botId: 'bot-bob',
            botName: 'Bob',
            avatar: null,
            agent: 'claude',
            sessionId: 'bot-group-member-bob'
          }
        ]
      },
      new Map([['op-bob', '[]']])
    )
    expect(
      shouldMarkGroupUnreadOnReply(groups, group, undefined, {
        excludeSessionId: 'bot-group-member-alice',
        isSessionWorking: () => false
      }).shouldMarkUnread
    ).toBe(false)

    // Once Bob's pending turn delivers and finishes with nothing else active -> marks unread once.
    store.delivered(['op-bob'])
    expect(
      shouldMarkGroupUnreadOnReply(groups, group, undefined, {
        excludeSessionId: 'bot-group-member-bob',
        isSessionWorking: () => false
      })
    ).toMatchObject({
      shouldMarkUnread: true,
      effectiveMode: 'final-completion'
    })
  })

  it('always marks unread in progress mode even while sibling work is active', () => {
    const { groups, group, isSessionWorking } = setupGroup({
      globalMode: 'progress',
      activeSessions: new Set(['bot-group-member-bob'])
    })
    expect(
      shouldMarkGroupUnreadOnReply(groups, group, undefined, {
        excludeSessionId: 'bot-group-member-alice',
        wokenCount: 2,
        isSessionWorking
      })
    ).toMatchObject({
      shouldMarkUnread: true,
      effectiveMode: 'progress'
    })
  })

  it('includes the replying bot override when group inherits or omits notificationMode', () => {
    const botFinal = setupGroup({
      globalMode: 'progress',
      groupMode: 'inherit',
      aliceBotMode: 'final-completion',
      activeSessions: new Set(['bot-group-member-bob'])
    })
    expect(
      shouldMarkGroupUnreadOnReply(botFinal.groups, botFinal.group, undefined, {
        excludeSessionId: 'bot-group-member-alice',
        isSessionWorking: botFinal.isSessionWorking
      })
    ).toMatchObject({
      effectiveMode: 'final-completion',
      shouldMarkUnread: false
    })

    const botProgress = setupGroup({
      globalMode: 'final-completion',
      aliceBotMode: 'progress',
      activeSessions: new Set(['bot-group-member-bob'])
    })
    expect(
      shouldMarkGroupUnreadOnReply(botProgress.groups, botProgress.group, undefined, {
        excludeSessionId: 'bot-group-member-alice',
        isSessionWorking: botProgress.isSessionWorking
      })
    ).toMatchObject({
      effectiveMode: 'progress',
      shouldMarkUnread: true
    })

    const groupWins = setupGroup({
      globalMode: 'progress',
      groupMode: 'progress',
      aliceBotMode: 'final-completion',
      activeSessions: new Set(['bot-group-member-bob'])
    })
    expect(
      shouldMarkGroupUnreadOnReply(groupWins.groups, groupWins.group, undefined, {
        excludeSessionId: 'bot-group-member-alice',
        isSessionWorking: groupWins.isSessionWorking
      })
    ).toMatchObject({
      effectiveMode: 'progress',
      shouldMarkUnread: true
    })
  })

  it('does not exclude the replying member active child work when checking room activity', () => {
    const { groups, group } = setupGroup({ globalMode: 'final-completion' })
    expect(
      botGroupRoomHasActiveWork(groups, group, undefined, {
        excludeSessionId: 'bot-group-member-alice',
        isSessionWorking: () => false,
        hasSessionActiveChildWork: (sessionId) => sessionId === 'bot-group-member-alice'
      })
    ).toBe(true)
  })

  it('matches handoff markdown prose semantics for inline code, block quotes, and link targets', () => {
    const { group } = setupGroup({ globalMode: 'final-completion' })
    const bots = [
      { id: 'bot-alice', name: 'Alice', paused: false },
      { id: 'bot-bob', name: 'Bob', paused: false }
    ]
    expect(
      botGroupReplyHasActiveMentionHandoff(
        group,
        undefined,
        bots,
        'bot-group-member-alice',
        '`@Bob check`'
      )
    ).toBe(false)
    expect(
      botGroupReplyHasActiveMentionHandoff(
        group,
        undefined,
        bots,
        'bot-group-member-alice',
        '> @Bob check'
      )
    ).toBe(false)
    expect(
      botGroupReplyHasActiveMentionHandoff(
        group,
        undefined,
        bots,
        'bot-group-member-alice',
        'See [doc](https://example.com/@Bob)'
      )
    ).toBe(false)
    expect(
      botGroupReplyHasActiveMentionHandoff(
        group,
        undefined,
        bots,
        'bot-group-member-alice',
        '@Bob check'
      )
    ).toBe(true)
  })

  it('detects unanswered remote asks even after more than five newer room messages arrive', () => {
    const { groups, group, store } = setupGroup({ globalMode: 'final-completion' })
    store.append({
      id: 'post-remote-old',
      groupId: group.id,
      author: { kind: 'owner' },
      text: 'Ask remote bot',
      createdAt: 1,
      turns: [],
      remoteAsks: [
        {
          requestId: 'req-old-1',
          environmentId: 'env-1',
          botId: 'remote-bot-1',
          chatSessionId: '55555555-5555-4555-8555-555555555553',
          computer: 'Mac Mini',
          joinedAfter: 0,
          name: 'RemoteBob',
          avatar: null,
          agent: 'claude',
          state: 'sent'
        }
      ]
    })
    for (let i = 1; i <= 6; i += 1) {
      store.append({
        id: `post-newer-${i}`,
        groupId: group.id,
        author: { kind: 'owner' },
        text: `Follow-up ${i}`,
        createdAt: 10 + i,
        turns: []
      })
    }
    expect(
      botGroupRoomHasActiveWork(groups, group, undefined, {
        excludeSessionId: 'bot-group-member-alice',
        isSessionWorking: () => false
      })
    ).toBe(true)
  })
})
