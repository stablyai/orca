import { afterEach, describe, expect, it, vi } from 'vitest'
import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotGroup } from '../../../../../shared/bots/bot-group'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowOwnershipSnapshot
} from '../../../../../shared/window-ownership/window-claims'
import { buildWindowOwnershipLookup } from '../../../../../shared/window-ownership/window-ownership-lookup'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { personWorkspaceKey } from '../../../../../shared/workspace/identity/person-workspace-key'
import { teammateViewHostId } from '../../../../../shared/workspace/identity/teammate-view-owner-name'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { Worktree } from '../../../../../shared/worktree/types'
import {
  resolveTabWindowSidebarScope,
  type ResolveTabWindowSidebarScopeInput
} from './tab-window-sidebar-scope'
import { getSidebarWorkspaceMarkerWindowKey } from './window-ownership-index'

const SSH_HOST = toSshExecutionHostId('ssh-box')
const SERVER_HOST = toRuntimeExecutionHostId('srv-1')
const OTHER_SERVER_HOST = toRuntimeExecutionHostId('srv-2')

function makeBot(overrides: Partial<Omit<Bot, 'hostId'>> & { hostId?: ExecutionHostId } = {}): Bot {
  const { hostId = LOCAL_EXECUTION_HOST_ID, ...rest } = overrides
  const bot: Bot = {
    id: 'bot-1',
    hostId: LOCAL_EXECUTION_HOST_ID,
    name: 'Bot builder',
    folder: 'bot-builder',
    folderWorkspaceId: 'fw-bot-1',
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: 'sess-home',
    createdAt: 1,
    updatedAt: 1,
    ...rest
  }
  return hostId === LOCAL_EXECUTION_HOST_ID ? bot : stampBotHost(hostId, bot)
}

function makeBotGroup(overrides: Partial<BotGroup> = {}): BotGroup {
  return {
    id: 'grp-1',
    hostId: LOCAL_EXECUTION_HOST_ID,
    name: 'Ops room',
    folder: 'ops-room',
    folderWorkspaceId: 'fw-grp-1',
    members: [{ botId: 'bot-1', sessionId: 'sess-1' }],
    replyMode: { kind: 'all' },
    threads: [],
    revision: 1,
    createdAt: 1,
    ...overrides
  }
}

function makeFolder(overrides: Partial<FolderWorkspace> = {}): FolderWorkspace {
  return {
    id: 'fw-1',
    projectGroupId: 'pg-1',
    name: 'Notes folder',
    folderPath: '/tmp/notes',
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

function makeGroup(overrides: Partial<ProjectGroup> = {}): ProjectGroup {
  return {
    id: 'pg-1',
    name: 'Notes',
    parentPath: null,
    parentGroupId: null,
    createdFrom: 'manual',
    tabOrder: 0,
    isCollapsed: false,
    color: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

function makeWorktree(overrides: Partial<Worktree> = {}): Worktree {
  return {
    id: 'repo-1::/tmp/wt-1',
    repoId: 'repo-1',
    instanceId: 'inst-1',
    path: '/tmp/wt-1',
    head: 'abc',
    branch: 'refs/heads/feat/sidebar',
    isBare: false,
    isMainWorktree: false,
    displayName: 'feat-sidebar',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1,
    hostId: LOCAL_EXECUTION_HOST_ID,
    ...overrides
  }
}

function makeInput(
  overrides: Partial<ResolveTabWindowSidebarScopeInput> = {}
): ResolveTabWindowSidebarScopeInput {
  return {
    tabRef: { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: 'repo-1::/tmp/wt-1' },
    botsEnabled: true,
    bots: [],
    groups: [],
    botHostListed: true,
    botHostListFailed: false,
    botHostDown: null,
    folderWorkspaces: [],
    projectGroups: [],
    worktrees: [],
    repoOf: (): Repo | undefined => undefined,
    discoveryCompleted: true,
    remembered: null,
    ...overrides
  }
}

describe('tab-window sidebar scope invariants', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('resolves every live tab source to its non-empty sidebar surface and never pending/unavailable', () => {
    const localBot = makeBot({ id: 'bot-local', folderWorkspaceId: 'fw-bot-local' })
    const remoteBot = makeBot({
      id: 'bot-srv',
      hostId: SERVER_HOST,
      name: 'Deploy bot',
      folderWorkspaceId: 'fw-bot-srv'
    })
    const personKey = personWorkspaceKey({
      folderWorkspaceId: 'fw-bot-srv',
      botId: 'bot-srv',
      accountId: 'acct-2'
    })
    const group = makeBotGroup()
    const localFolder = makeFolder({ id: 'fw-local', projectGroupId: 'pg-local', name: 'Local' })
    const sshFolder = makeFolder({
      id: 'fw-ssh',
      projectGroupId: 'pg-ssh',
      name: 'Remote docs',
      connectionId: 'ssh-box'
    })
    const localWt = makeWorktree()
    const sshWt = makeWorktree({ id: 'repo-ssh::/srv/wt', repoId: 'repo-ssh', hostId: SSH_HOST })
    const base = makeInput({
      bots: [localBot, remoteBot],
      groups: [group],
      folderWorkspaces: [localFolder, sshFolder],
      projectGroups: [
        makeGroup({ id: 'pg-local' }),
        makeGroup({ id: 'pg-ssh', connectionId: 'ssh-box' })
      ],
      worktrees: [localWt, sshWt]
    })

    const cases = [
      {
        tabRef: {
          hostId: LOCAL_EXECUTION_HOST_ID,
          workspaceKey: folderWorkspaceKey('fw-bot-local')
        },
        expected: {
          kind: 'bot',
          claim: {
            kind: 'bot',
            hostId: LOCAL_EXECUTION_HOST_ID,
            homeWorkspaceKey: folderWorkspaceKey('fw-bot-local'),
            botId: 'bot-local'
          }
        }
      },
      {
        tabRef: { hostId: SERVER_HOST, workspaceKey: folderWorkspaceKey('fw-bot-srv') },
        expected: {
          kind: 'bot',
          claim: {
            kind: 'bot',
            hostId: SERVER_HOST,
            homeWorkspaceKey: folderWorkspaceKey('fw-bot-srv'),
            botId: 'bot-srv'
          }
        }
      },
      {
        tabRef: { hostId: teammateViewHostId(personKey), workspaceKey: personKey },
        expected: {
          kind: 'bot',
          claim: {
            kind: 'bot',
            hostId: SERVER_HOST,
            homeWorkspaceKey: folderWorkspaceKey('fw-bot-srv'),
            botId: 'bot-srv'
          }
        }
      },
      {
        tabRef: { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: folderWorkspaceKey('fw-grp-1') },
        expected: {
          kind: 'bot',
          claim: {
            kind: 'bot',
            hostId: LOCAL_EXECUTION_HOST_ID,
            homeWorkspaceKey: folderWorkspaceKey('fw-grp-1'),
            botId: 'grp-1'
          }
        }
      },
      {
        tabRef: { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: folderWorkspaceKey('fw-local') },
        expected: { kind: 'workspace', name: 'Local' }
      },
      {
        tabRef: { hostId: SSH_HOST, workspaceKey: folderWorkspaceKey('fw-ssh') },
        expected: { kind: 'workspace', name: 'Remote docs' }
      },
      {
        tabRef: { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: localWt.id },
        expected: { kind: 'workspace', name: 'feat-sidebar' }
      },
      {
        tabRef: { hostId: SSH_HOST, workspaceKey: sshWt.id },
        expected: { kind: 'workspace', name: 'feat-sidebar' }
      },
      {
        tabRef: { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: FLOATING_TERMINAL_WORKTREE_ID },
        expected: { kind: 'floating' }
      }
    ] as const

    for (const { tabRef, expected } of cases) {
      expect(resolveTabWindowSidebarScope({ ...base, tabRef })).toMatchObject(expected)
    }
  })

  it('never stays pending once discovery/listing settle and distinguishes failed bot reads from deletions', () => {
    const botRef = { hostId: SERVER_HOST, workspaceKey: folderWorkspaceKey('fw-bot-srv') }

    expect(resolveTabWindowSidebarScope(makeInput({ tabRef: null }))).toEqual({ kind: 'pending' })
    expect(
      resolveTabWindowSidebarScope(
        makeInput({ tabRef: botRef, botHostListed: false, botHostDown: 'offline' })
      )
    ).toMatchObject({ kind: 'bot', claim: { hostId: SERVER_HOST } })

    expect(
      resolveTabWindowSidebarScope(
        makeInput({ tabRef: botRef, botHostListed: false, botHostListFailed: true })
      )
    ).toEqual({ kind: 'unavailable', reason: 'bot-unavailable', label: null })

    expect(
      resolveTabWindowSidebarScope(
        makeInput({ tabRef: botRef, remembered: { kind: 'bot', name: 'Deploy bot' } })
      )
    ).toEqual({ kind: 'unavailable', reason: 'bot-deleted', label: 'Deploy bot' })

    const archivedWt = makeWorktree({ isArchived: true })
    expect(
      resolveTabWindowSidebarScope(
        makeInput({
          tabRef: { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: archivedWt.id },
          worktrees: [archivedWt]
        })
      )
    ).toEqual({ kind: 'unavailable', reason: 'workspace-archived', label: 'feat-sidebar' })

    expect(
      resolveTabWindowSidebarScope(
        makeInput({
          tabRef: { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: 'repo-1::/tmp/gone' }
        })
      )
    ).toEqual({ kind: 'unavailable', reason: 'workspace-deleted', label: 'gone' })
  })

  it('suppresses parent-owner markers in tab windows without suppressing unrelated hosts or third windows', () => {
    const personKey = personWorkspaceKey({
      folderWorkspaceId: 'fw-bot-1',
      botId: 'bot-1',
      accountId: 'acct-2'
    })
    const homeKey = folderWorkspaceKey('fw-bot-1')
    const srvBot = makeBot({ id: 'bot-1', hostId: SERVER_HOST, folderWorkspaceId: 'fw-bot-1' })

    vi.stubGlobal('window', {
      api: { ownership: { windowKey: 'win-tab', windowKind: 'tab' } }
    })
    const snapshot: WindowOwnershipSnapshot = {
      claims: [
        {
          windowKey: 'win-bot',
          windowNumber: 2,
          claims: [{ kind: 'bot', hostId: SERVER_HOST, homeWorkspaceKey: homeKey, botId: 'bot-1' }]
        },
        {
          windowKey: 'win-tab',
          windowNumber: 3,
          claims: [
            {
              kind: 'group',
              hostId: teammateViewHostId(personKey),
              workspaceKey: personKey,
              groupId: 'grp-tab'
            }
          ]
        },
        {
          windowKey: 'win-other',
          windowNumber: 4,
          claims: [{ kind: 'workspace', hostId: SERVER_HOST, workspaceKey: 'repo-1::/tmp/other' }]
        }
      ],
      ownerByWorkspace: {
        [workspaceIdentityOf(SERVER_HOST, homeKey)]: 'win-bot',
        [workspaceIdentityOf(SERVER_HOST, 'repo-1::/tmp/worker')]: 'win-bot',
        [workspaceIdentityOf(SERVER_HOST, 'repo-1::/tmp/other')]: 'win-other',
        [workspaceIdentityOf(OTHER_SERVER_HOST, homeKey)]: MAIN_WINDOW_KEY
      }
    }
    const lookup = buildWindowOwnershipLookup(snapshot)

    expect(
      getSidebarWorkspaceMarkerWindowKey(homeKey, SERVER_HOST, lookup, 'win-tab', [srvBot])
    ).toBeNull()
    expect(
      getSidebarWorkspaceMarkerWindowKey('repo-1::/tmp/worker', SERVER_HOST, lookup, 'win-tab', [
        srvBot
      ])
    ).toBeNull()
    expect(
      getSidebarWorkspaceMarkerWindowKey('repo-1::/tmp/other', SERVER_HOST, lookup, 'win-tab', [
        srvBot
      ])
    ).toBe('win-other')
    // Same physical folder key on an unrelated host must NOT be suppressed.
    expect(
      getSidebarWorkspaceMarkerWindowKey(homeKey, OTHER_SERVER_HOST, lookup, 'win-tab', [srvBot])
    ).toBe(MAIN_WINDOW_KEY)
  })
})
