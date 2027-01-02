import { describe, expect, it } from 'vitest'
import type { Bot } from '#shared/bot-types'
import type { BotChatTreeRead } from '#shared/bots/chat-tree/bot-chat-tree'
import { botHostKey } from '#shared/bots/hosts/bot-host-key'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { Repo } from '#shared/repository/repo-types'
import type { HostSectionRow } from '#shared/sidebar-list/hosts/host-section-rows'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { WorktreeWithLineage } from '#shared/rpc-contract/workspaces/worktree-rpc-results'
import type { Worktree } from '#shared/worktree/types'
import { getRenderRowOptionId } from '../navigation/active-descendant-option'
import {
  getCyclableSidebarTargets,
  resolveCycledSidebarTarget
} from '../navigation/worktree-keyboard-cycle'
import { attachProjectBotsToHeaders } from './project-bot-rows'
import { buildShortcutTargetsFromRenderedRows } from './visible-worktrees'
import { projectLocalWorktreeLineageUpdate } from '@/store/slices/worktrees/metadata/worktree-lineage-refresh'
import { mergeRemoteWorktreeLineage } from '@/store/slices/worktrees/listing/worktree-owner-settings'

const NOW = 1_800_000_000_000
const HOUR = 60 * 60 * 1000

const repo: Repo = {
  id: 'repo-acme',
  path: '/work/acme',
  displayName: 'Acme',
  badgeColor: '',
  addedAt: 0
}

const worktree: Worktree = {
  id: 'repo-acme::/work/acme-feat',
  repoId: 'repo-acme',
  hostId: 'local',
  path: '/work/acme-feat',
  head: 'abc1234',
  branch: 'refs/heads/feat/payments',
  isBare: false,
  isMainWorktree: false,
  displayName: 'feat-payments',
  comment: '',
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: NOW
}

const projectBot: Bot = {
  id: 'bot-acme',
  name: 'Acme Bot',
  hostId: 'local',
  agent: 'claude',
  folder: 'acme-bot',
  folderWorkspaceId: 'fw-acme-home',
  projectId: 'proj-acme',
  projectOwned: true,
  avatar: 'mascot',
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'chat-home',
  createdAt: 0,
  updatedAt: 0
}

const botHome: FolderWorkspace = {
  id: 'fw-acme-home',
  projectGroupId: 'bots-group',
  name: 'Acme Bot',
  folderPath: '/home/.orca/bots/acme-bot',
  linkedTask: null,
  comment: '',
  lastActivityAt: 0,
  createdAt: 0,
  updatedAt: 0,
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0
}

const baseRows: HostSectionRow[] = [
  {
    type: 'header',
    key: 'repo:repo-acme',
    label: 'Acme',
    count: 1,
    icon: { kind: 'project' },
    repo
  },
  {
    type: 'item',
    rowKey: 'repo-acme::/work/acme-feat',
    sectionKey: 'repo:repo-acme',
    worktree,
    repo,
    depth: 0,
    groupDepth: 0,
    isLastLineageChild: true,
    lineageChildCount: 0
  }
]

describe('attachProjectBotsToHeaders', () => {
  it('surfaces active/recent non-Home, non-group sub-chats alongside worktrees, suppresses header highlight when a sub-chat is active, and hides sub-chats when collapsed', () => {
    const chatTree: BotChatTreeRead = {
      chats: [
        {
          chatId: 'chat-home',
          title: 'Home Chat',
          origin: 'home',
          live: 'idle',
          lastActiveAt: NOW,
          unread: false,
          closed: false,
          running: [],
          runningTotal: 0,
          finished: [],
          finishedTotal: 0,
          failedTotal: 0
        },
        {
          chatId: 'chat-handoff-1',
          title: 'Release triage',
          origin: 'side',
          live: 'replying',
          lastActiveAt: NOW - 5 * 60_000,
          unread: false,
          closed: false,
          running: [],
          runningTotal: 0,
          finished: [],
          finishedTotal: 0,
          failedTotal: 0
        },
        {
          chatId: 'chat-auto-1',
          title: 'Nightly audit',
          origin: 'automation',
          live: 'idle',
          lastActiveAt: NOW - 2 * HOUR,
          unread: false,
          closed: false,
          running: [],
          runningTotal: 0,
          finished: [],
          finishedTotal: 0,
          failedTotal: 0
        },
        {
          chatId: 'bot-group-member-99',
          title: 'Group room',
          origin: 'side',
          live: 'replying',
          lastActiveAt: NOW,
          unread: false,
          closed: false,
          running: [],
          runningTotal: 0,
          finished: [],
          finishedTotal: 0,
          failedTotal: 0
        }
      ],
      workspaceChats: {}
    }

    const chatTreesByBotKey = new Map([[botHostKey(projectBot.hostId, projectBot.id), chatTree]])
    const projects = [{ id: 'proj-acme', sourceRepoIds: ['repo-acme'] }]

    const expanded = attachProjectBotsToHeaders({
      rows: baseRows,
      groupBy: 'repo',
      collapsedGroups: new Set(),
      projects,
      projectHostSetups: [],
      projectBots: [projectBot],
      botHomes: [botHome],
      chatTreesByBotKey,
      activeHomeKey: folderWorkspaceKey(botHome.id),
      activeFrontChatId: 'chat-handoff-1',
      now: NOW
    })

    // Header + 2 surfaced sub-chats (side + automation; home & group excluded) + git worktree row.
    expect(expanded.rows.map((row) => row.type)).toEqual([
      'header',
      'project-bot-chat',
      'project-bot-chat',
      'item'
    ])
    const header = expanded.rows[0]!
    expect(header.type === 'header' && header.projectBot?.subChatActive).toBe(true)
    const firstSubChat = expanded.rows[1]!
    expect(
      firstSubChat.type === 'project-bot-chat' && {
        id: firstSubChat.chat.chatId,
        isActive: firstSubChat.isActive
      }
    ).toEqual({ id: 'chat-handoff-1', isActive: true })
    const secondSubChat = expanded.rows[2]!
    expect(
      secondSubChat.type === 'project-bot-chat' && {
        id: secondSubChat.chat.chatId,
        isActive: secondSubChat.isActive
      }
    ).toEqual({ id: 'chat-auto-1', isActive: false })

    // When Home Chat is in front, subChatActive is unset so the Project header highlights as Home Chat.
    const homeActive = attachProjectBotsToHeaders({
      rows: baseRows,
      groupBy: 'repo',
      collapsedGroups: new Set(),
      projects,
      projectHostSetups: [],
      projectBots: [projectBot],
      botHomes: [botHome],
      chatTreesByBotKey,
      activeHomeKey: folderWorkspaceKey(botHome.id),
      activeFrontChatId: 'chat-home',
      now: NOW
    })
    expect(
      homeActive.rows[0]?.type === 'header' && homeActive.rows[0].projectBot?.subChatActive
    ).toBeUndefined()

    // Collapsed Project header keeps Project Bot represented (not moved to upper Bots) and hides sub-chats.
    const collapsed = attachProjectBotsToHeaders({
      rows: [baseRows[0]!],
      groupBy: 'repo',
      collapsedGroups: new Set(['repo:repo-acme']),
      projects,
      projectHostSetups: [],
      projectBots: [projectBot],
      botHomes: [botHome],
      chatTreesByBotKey,
      now: NOW
    })
    expect(collapsed.rows.map((row) => row.type)).toEqual(['header'])
    expect(collapsed.representedBotKeys.size).toBe(1)
    expect(collapsed.expandedBots).toHaveLength(0)
  })

  it('emits project-bot-read-error on chatTree read failure, wires Project Bot header and sub-chats into keyboard cycling/shortcuts, and resolves reveal option IDs', () => {
    const botKey = botHostKey(projectBot.hostId, projectBot.id)
    const chatTree: BotChatTreeRead = {
      chats: [
        {
          chatId: 'chat-sub-1',
          title: 'Release triage',
          origin: 'side',
          live: 'replying',
          lastActiveAt: NOW,
          unread: false,
          closed: false,
          running: [],
          runningTotal: 0,
          finished: [],
          finishedTotal: 0,
          failedTotal: 0
        }
      ],
      workspaceChats: {}
    }
    const projects = [{ id: 'proj-acme', sourceRepoIds: ['repo-acme'] }]
    const expanded = attachProjectBotsToHeaders({
      rows: baseRows,
      groupBy: 'repo',
      collapsedGroups: new Set(),
      projects,
      projectHostSetups: [],
      projectBots: [projectBot],
      botHomes: [botHome],
      chatTreesByBotKey: new Map([[botKey, chatTree]]),
      failedBotKeys: new Set([botKey]),
      activeHomeKey: folderWorkspaceKey(botHome.id),
      activeFrontChatId: 'chat-sub-1',
      now: NOW
    })

    expect(expanded.rows.map((row) => row.type)).toEqual([
      'header',
      'project-bot-chat',
      'project-bot-read-error',
      'item'
    ])

    // Reveal option IDs resolve for both Project Bot header and surfaced sub-chat.
    expect(getRenderRowOptionId(expanded.rows[0])).toBe('worktree-list-option-repo%3Arepo-acme')
    expect(getRenderRowOptionId(expanded.rows[1])).toBe(
      `worktree-list-option-${encodeURIComponent('project-bot-chat:local:bot-acme:chat-sub-1')}`
    )

    // Keyboard cycling & Cmd+1..9 include header -> sub-chat -> worktree in visual order.
    const targets = getCyclableSidebarTargets(expanded.rows, 'duplicate-in-groups')
    expect(
      targets.map((target) => (target.kind === 'workspace' ? target.row.rowKey : target.key))
    ).toEqual([
      'repo:repo-acme',
      'project-bot-chat:local:bot-acme:chat-sub-1',
      'repo-acme::/work/acme-feat'
    ])

    // Stepping down from the active sub-chat advances to the worktree item below it (not back to header).
    const nextDown = resolveCycledSidebarTarget({
      rows: expanded.rows,
      pinnedDisplayPolicy: 'duplicate-in-groups',
      activeWorktreeId: folderWorkspaceKey(botHome.id),
      activeWorkspaceExecutionHostId: 'local',
      lastActiveWorkspace: null,
      navHistory: [],
      navHistoryIndex: -1,
      direction: 'down'
    })
    expect(nextDown?.kind === 'workspace' && nextDown.row.rowKey).toBe('repo-acme::/work/acme-feat')

    const shortcutTargets = buildShortcutTargetsFromRenderedRows(
      expanded.rows,
      'duplicate-in-groups'
    )
    expect(shortcutTargets.map((target) => target.id)).toEqual([
      folderWorkspaceKey(botHome.id),
      'project-bot-chat:local:bot-acme:chat-sub-1',
      'repo-acme::/work/acme-feat'
    ])
  })

  it('clears botOwner and lineage immediately when promoting a hidden worker worktree on local or remote hosts without altering branch or identity', () => {
    const botStamped: WorktreeWithLineage = {
      ...worktree,
      id: 'repo-acme::/work/acme-worker',
      branch: 'refs/heads/feat/worker-branch',
      displayName: 'worker-branch',
      parentWorktreeId: null,
      childWorktreeIds: [],
      lineage: null,
      workspaceLineage: {
        childWorkspaceKey: 'worktree:repo-acme::/work/acme-worker',
        childInstanceId: 'inst-worker',
        parentWorkspaceKey: folderWorkspaceKey(botHome.id),
        parentInstanceId: botHome.id,
        origin: 'orchestration',
        capture: { source: 'orchestration-context', confidence: 'explicit' },
        createdAt: NOW
      },
      botOwner: {
        botId: projectBot.id,
        installationId: 'inst-1',
        how: 'created'
      }
    }

    // Local promotion (`noParent: true` -> `clearedBotOwner: true`).
    const localUpdated = projectLocalWorktreeLineageUpdate(
      { repos: [repo], worktreesByRepo: { [repo.id]: [botStamped] } },
      botStamped.id,
      {
        target: { kind: 'local' },
        hostId: 'local',
        lineage: null,
        workspaceLineage: null,
        clearedBotOwner: true
      }
    )
    const promotedLocal = localUpdated[repo.id]?.[0]
    expect(promotedLocal).toMatchObject({
      botOwner: undefined,
      workspaceLineage: null,
      parentWorktreeId: null,
      branch: 'refs/heads/feat/worker-branch',
      displayName: 'worker-branch'
    })

    // Remote promotion (`worktree.set({ noParent: true })` reply without botOwner).
    const remoteRepo: Repo = { ...repo, executionHostId: 'runtime:env-1' }
    const remoteStamped: WorktreeWithLineage = { ...botStamped, hostId: 'runtime:env-1' }
    const remoteUpdated = mergeRemoteWorktreeLineage(
      { repos: [remoteRepo], worktreesByRepo: { [repo.id]: [remoteStamped] } },
      {
        ...remoteStamped,
        lineage: null,
        workspaceLineage: null,
        parentWorktreeId: null,
        childWorktreeIds: [],
        botOwner: undefined
      },
      'runtime:env-1'
    )
    const promotedRemote = remoteUpdated[repo.id]?.[0]
    expect(promotedRemote).toMatchObject({
      botOwner: undefined,
      workspaceLineage: null,
      branch: 'refs/heads/feat/worker-branch'
    })
  })
})
