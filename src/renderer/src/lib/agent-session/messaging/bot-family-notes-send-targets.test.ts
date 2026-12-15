import { describe, expect, it } from 'vitest'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotChatTreeChat, BotChatTreeRead } from '../../../../../shared/bots/bot-chat-tree'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { toRemoteRuntimePtyId } from '../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import {
  collectSiblingWorkspaces,
  deriveParentBotSendTarget,
  deriveSiblingWorktreeSendTargets,
  findParentBotAndHome,
  resolveBotItemForWorktree
} from './bot-family-notes-send-targets'

function makeBot(overrides: Partial<Bot> = {}): Bot {
  return {
    id: 'bot-1',
    name: 'Claw',
    hostId: 'local',
    folder: 'claw',
    folderWorkspaceId: 'fw-bot-1',
    agent: 'codex',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: 'home-session-1',
    createdAt: 0,
    updatedAt: 0,
    ...overrides
  }
}

function makeFolder(
  id: string,
  executionHostId?: FolderWorkspace['executionHostId']
): FolderWorkspace {
  return {
    id,
    projectGroupId: 'pg-1',
    name: id,
    folderPath: `/tmp/${id}`,
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    createdAt: 0,
    updatedAt: 0,
    ...(executionHostId ? { executionHostId } : {})
  }
}

function makeChat(overrides: Partial<BotChatTreeChat> = {}): BotChatTreeChat {
  return {
    chatId: 'home-session-1',
    title: 'Home Chat',
    origin: 'home',
    live: 'idle',
    lastActiveAt: 100,
    unread: false,
    closed: false,
    running: [],
    runningTotal: 0,
    finished: [],
    finishedTotal: 0,
    failedTotal: 0,
    ...overrides
  }
}

function makeItem(overrides: Partial<BotItem> = {}): BotItem {
  return {
    uid: 'item-uid-1',
    number: 42,
    owner: { botId: 'bot-1', name: 'Claw' },
    title: 'Send annotations to parent bot',
    description: null,
    doneMeans: null,
    status: 'working',
    chat: { id: 'thread-chat-1', kind: 'thread', title: 'Slack #frontend' },
    madeBy: null,
    question: null,
    closeNote: null,
    wait: null,
    links: [],
    version: 1,
    lastEventId: 'e1',
    othersLastEventId: 'e1',
    snoozedUntil: null,
    lastActivityAt: 1000,
    createdAt: 900,
    updatedAt: 1000,
    closedAt: null,
    ...overrides
  }
}

function makeWorktree(overrides: Partial<Worktree> = {}): Worktree {
  return {
    id: 'repo::/tmp/wt-a',
    repoId: 'repo',
    displayName: 'wt-a',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    path: '/tmp/wt-a',
    head: 'abc123',
    branch: 'refs/heads/feat-a',
    isBare: false,
    isMainWorktree: false,
    ...overrides
  }
}

describe('bot-family-notes-send-targets', () => {
  it('finds the nearest bot home on the matching host across nested ancestor folders', () => {
    const remoteHostId = toRuntimeExecutionHostId('env-1')
    const localBot = makeBot({ id: 'bot-local', hostId: 'local', folderWorkspaceId: 'fw-home' })
    const remoteBot = stampBotHost(
      remoteHostId,
      makeBot({
        id: 'bot-remote',
        folderWorkspaceId: 'fw-home'
      })
    )
    const folders = [
      makeFolder('fw-intermediate', remoteHostId),
      makeFolder('fw-home', remoteHostId)
    ]

    const found = findParentBotAndHome(folders, [localBot, remoteBot])
    expect(found?.bot.id).toBe('bot-remote')
    expect(found?.home.id).toBe('fw-home')
  })

  it('resolves the open linked item via dispatch link worktreeId and falls back to chatTree dispatchId for older hosts', () => {
    const worktreeId = 'repo::/tmp/wt-child'
    const closedItem = makeItem({
      uid: 'closed-1',
      number: 10,
      status: 'done',
      lastActivityAt: 5000,
      links: [
        {
          kind: 'dispatch',
          ref: 'ctx_old',
          latest: null,
          title: 'Old worker',
          state: 'completed',
          host: null,
          startedAt: 100,
          settledAt: 200,
          report: null,
          worktreeId,
          pr: null
        }
      ]
    })
    const openItem = makeItem({
      uid: 'open-1',
      number: 42,
      status: 'working',
      lastActivityAt: 2000,
      links: [
        {
          kind: 'dispatch',
          ref: 'ctx_live',
          latest: null,
          title: 'Active worker',
          state: 'working',
          host: null,
          startedAt: 1000,
          settledAt: null,
          report: null,
          worktreeId,
          pr: null
        }
      ]
    })

    expect(resolveBotItemForWorktree(worktreeId, [closedItem, openItem])?.number).toBe(42)

    // Older host omits `worktreeId` on dispatch link: match via `chatTree` dispatchId (`latest` follow-up).
    const legacyHostItem = makeItem({
      uid: 'legacy-1',
      number: 77,
      links: [
        {
          kind: 'dispatch',
          ref: 'ctx_root',
          latest: 'ctx_followup',
          title: 'Continued worker',
          state: 'working',
          host: null,
          startedAt: 1000,
          settledAt: null,
          report: null,
          pr: null
        }
      ]
    })
    const chatTree: Pick<BotChatTreeRead, 'chats'> = {
      chats: [
        makeChat({
          running: [
            {
              key: 'worker:ctx_followup',
              title: 'Continued worker',
              state: 'running',
              startedAt: 1000,
              worktreeId,
              dispatchId: 'ctx_followup'
            }
          ],
          runningTotal: 1
        })
      ]
    }
    expect(resolveBotItemForWorktree(worktreeId, [legacyHostItem], chatTree)?.number).toBe(77)

    // Worker read failed (`worktreeId: null`): still recovers via `chatTree` dispatchId.
    const nullWorktreeItem = makeItem({
      uid: 'null-wt-1',
      number: 78,
      links: [
        {
          kind: 'dispatch',
          ref: 'ctx_root',
          latest: 'ctx_followup',
          title: 'Worker with null worktreeId',
          state: 'working',
          host: null,
          startedAt: 1000,
          settledAt: null,
          report: null,
          worktreeId: null,
          pr: null
        }
      ]
    })
    expect(resolveBotItemForWorktree(worktreeId, [nullWorktreeItem], chatTree)?.number).toBe(78)

    // Explicit different `worktreeId` stays authoritative even if `chatTree` shares the dispatchId.
    const otherWorktreeItem = makeItem({
      uid: 'other-wt-1',
      number: 79,
      links: [
        {
          kind: 'dispatch',
          ref: 'ctx_root',
          latest: 'ctx_followup',
          title: 'Worker on another worktree',
          state: 'working',
          host: null,
          startedAt: 1000,
          settledAt: null,
          report: null,
          worktreeId: 'repo::/tmp/wt-other',
          pr: null
        }
      ]
    })
    expect(resolveBotItemForWorktree(worktreeId, [otherWorktreeItem], chatTree)).toBeNull()
  })

  it('routes parent bot to linked item liveSessionId after /clear, and falls back when chat is closed', () => {
    const bot = makeBot()
    const worktreeId = 'repo::/tmp/wt-child'
    const linkedItem = {
      uid: 'item-1',
      number: 42,
      title: 'Fix sidebar',
      status: 'working' as const,
      chatId: 'thread-chat-1',
      chatTitle: 'Slack #frontend',
      chatKind: 'thread' as const,
      chatGone: false
    }
    const activeTree: BotChatTreeRead = {
      chats: [
        makeChat({ chatId: 'home-session-1', liveSessionId: 'home-session-2' }),
        makeChat({
          chatId: 'thread-chat-1',
          liveSessionId: 'thread-chat-1-cleared',
          title: 'Slack #frontend',
          origin: 'slack',
          live: 'replying'
        })
      ],
      workspaceChats: { [worktreeId]: 'home-session-1' }
    }

    const routedToItemChat = deriveParentBotSendTarget({
      bot,
      sourceWorktreeId: worktreeId,
      chatTree: activeTree,
      linkedItem,
      hostOffline: false
    })
    expect(routedToItemChat.sessionId).toBe('thread-chat-1-cleared')
    expect(routedToItemChat.chatTitle).toBe('Slack #frontend')
    expect(routedToItemChat.liveState).toBe('replying')
    expect(routedToItemChat.status).toBe('eligible')

    // Closed item chat falls back to active Home Chat liveSessionId.
    const closedTree: BotChatTreeRead = {
      chats: [
        makeChat({ chatId: 'home-session-1', liveSessionId: 'home-session-2' }),
        makeChat({
          chatId: 'thread-chat-1',
          title: 'Slack #frontend',
          origin: 'slack',
          closed: true
        })
      ],
      workspaceChats: { [worktreeId]: 'thread-chat-1' }
    }
    const fallbackTarget = deriveParentBotSendTarget({
      bot,
      sourceWorktreeId: worktreeId,
      chatTree: closedTree,
      linkedItem,
      hostOffline: false
    })
    expect(fallbackTarget.sessionId).toBe('home-session-2')
    expect(fallbackTarget.isHomeChat).toBe(true)

    const offlineTarget = deriveParentBotSendTarget({
      bot,
      sourceWorktreeId: worktreeId,
      chatTree: activeTree,
      linkedItem,
      hostOffline: true
    })
    expect(offlineTarget.status).toBe('disabled')
    expect(offlineTarget.disabledReason).toBe('Bot host is offline')

    const pausedTarget = deriveParentBotSendTarget({
      bot: makeBot({ paused: true }),
      sourceWorktreeId: worktreeId,
      chatTree: activeTree,
      linkedItem,
      hostOffline: false
    })
    expect(pausedTarget.status).toBe('disabled')
    expect(pausedTarget.disabledReason).toBe('Bot is paused')
  })

  it('collects sibling workspaces excluding the source and archived rows', () => {
    const source = makeWorktree({ id: 'repo::/tmp/wt-source', displayName: 'source' })
    const siblingA = makeWorktree({ id: 'repo::/tmp/wt-a', displayName: 'sibling-a' })
    const nestedB = makeWorktree({ id: 'repo::/tmp/wt-b', displayName: 'sibling-b' })
    const archived = makeWorktree({ id: 'repo::/tmp/wt-old', displayName: 'old', isArchived: true })

    const siblings = collectSiblingWorkspaces({
      sourceWorktreeId: source.id,
      childWorktrees: [source, siblingA, archived],
      lineageChildrenByParentIdentity: new Map([['local::repo::/tmp/wt-a', [nestedB]]]),
      extraWorktrees: [siblingA]
    })

    expect(siblings.map((w) => w.id)).toEqual(['repo::/tmp/wt-a', 'repo::/tmp/wt-b'])
  })

  it('keeps same-id sibling workspaces on other hosts distinct and binds tabs only to their matching host', () => {
    const sharedId = 'repo::/tmp/wt-shared'
    const remoteHostId = toRuntimeExecutionHostId('server-a')
    const localCopy = makeWorktree({
      id: sharedId,
      hostId: LOCAL_EXECUTION_HOST_ID,
      displayName: 'Local Twin'
    })
    const localUnqualifiedCopy = makeWorktree({
      id: sharedId,
      displayName: 'Local Unqualified'
    })
    const remoteCopy = makeWorktree({
      id: sharedId,
      hostId: remoteHostId,
      displayName: 'Remote Twin'
    })

    // Remote twin with the same worktreeId is not excluded by a local source, while local copies are excluded/deduped.
    const siblingsFromLocalSource = collectSiblingWorkspaces({
      sourceWorktreeId: sharedId,
      sourceHostId: LOCAL_EXECUTION_HOST_ID,
      childWorktrees: [localCopy, localUnqualifiedCopy],
      lineageChildrenByParentIdentity: new Map(),
      extraWorktrees: [remoteCopy]
    })
    expect(siblingsFromLocalSource).toEqual([remoteCopy])

    // When both twins are siblings of another source, tabs only attach to their matching host sibling.
    const bothSiblings = collectSiblingWorkspaces({
      sourceWorktreeId: 'repo::/tmp/wt-other',
      sourceHostId: LOCAL_EXECUTION_HOST_ID,
      childWorktrees: [localCopy, localUnqualifiedCopy],
      lineageChildrenByParentIdentity: new Map(),
      extraWorktrees: [remoteCopy]
    })
    expect(bothSiblings).toEqual([localCopy, remoteCopy])

    const localLeafId = '00000000-0000-4000-8000-000000000001'
    const remoteLeafId = '00000000-0000-4000-8000-000000000002'
    const localPaneKey = makePaneKey('tab-local', localLeafId)
    const remotePaneKey = makePaneKey('tab-remote', remoteLeafId)
    const targets = deriveSiblingWorktreeSendTargets({
      siblingWorktrees: bothSiblings,
      chatNames: new Map(),
      state: {
        agentStatusByPaneKey: acceptedAgentStatuses([
          [
            localPaneKey,
            {
              paneKey: localPaneKey,
              state: 'done',
              agentType: 'claude',
              prompt: '',
              stateStartedAt: 100,
              updatedAt: 100,
              stateHistory: []
            }
          ],
          [
            remotePaneKey,
            {
              paneKey: remotePaneKey,
              state: 'done',
              agentType: 'codex',
              prompt: '',
              stateStartedAt: 100,
              updatedAt: 100,
              stateHistory: []
            }
          ]
        ]),
        tabsByWorktree: {
          [sharedId]: [
            {
              id: 'tab-local',
              ptyId: 'pty-local-1',
              worktreeId: sharedId,
              title: 'Local Terminal',
              customTitle: null,
              color: null,
              sortOrder: 0,
              createdAt: 1
            },
            {
              id: 'tab-remote',
              ptyId: toRemoteRuntimePtyId('pty-remote-1', 'server-a'),
              worktreeId: sharedId,
              title: 'Remote Terminal',
              customTitle: null,
              color: null,
              sortOrder: 1,
              createdAt: 2
            }
          ]
        },
        unifiedTabsByWorktree: {
          [sharedId]: [
            {
              id: 'chat-tab-local',
              entityId: 'sess-local',
              groupId: 'g1',
              worktreeId: sharedId,
              contentType: 'agent-session',
              label: 'Local Chat',
              customLabel: null,
              color: null,
              sortOrder: 0,
              createdAt: 1,
              agentSessionAgent: 'claude',
              executionHostId: LOCAL_EXECUTION_HOST_ID
            },
            {
              id: 'chat-tab-remote',
              entityId: 'sess-remote',
              groupId: 'g1',
              worktreeId: sharedId,
              contentType: 'agent-session',
              label: 'Remote Chat',
              customLabel: null,
              color: null,
              sortOrder: 1,
              createdAt: 2,
              agentSessionAgent: 'codex',
              executionHostId: remoteHostId
            }
          ]
        },
        terminalLayoutsByTabId: {
          'tab-local': {
            root: { type: 'leaf', leafId: localLeafId },
            activeLeafId: localLeafId,
            expandedLeafId: null,
            ptyIdsByLeafId: { [localLeafId]: 'pty-local-1' }
          },
          'tab-remote': {
            root: { type: 'leaf', leafId: remoteLeafId },
            activeLeafId: remoteLeafId,
            expandedLeafId: null,
            ptyIdsByLeafId: { [remoteLeafId]: toRemoteRuntimePtyId('pty-remote-1', 'server-a') }
          }
        },
        ptyIdsByTabId: {
          'tab-local': ['pty-local-1'],
          'tab-remote': [toRemoteRuntimePtyId('pty-remote-1', 'server-a')]
        },
        runtimePaneTitlesByTabId: {}
      }
    })

    expect(
      targets.map((target) => ({
        host: target.targetHostId,
        workspace: target.workspaceLabel,
        tabId: target.tabId
      }))
    ).toEqual([
      { host: LOCAL_EXECUTION_HOST_ID, workspace: 'Local Twin', tabId: 'tab-local' },
      { host: LOCAL_EXECUTION_HOST_ID, workspace: 'Local Twin', tabId: 'chat-tab-local' },
      { host: remoteHostId, workspace: 'Remote Twin', tabId: 'tab-remote' },
      { host: remoteHostId, workspace: 'Remote Twin', tabId: 'chat-tab-remote' }
    ])
  })
})
