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
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { Worktree } from '../../../../../shared/worktree/types'
import {
  resolveTabWindowSidebarScope,
  type ResolveTabWindowSidebarScopeInput
} from './tab-window-sidebar-scope'
import { getSidebarWorkspaceMarkerWindowKey } from './window-ownership-index'

const SSH_HOST = toSshExecutionHostId('ssh-box')
const SERVER_HOST = toRuntimeExecutionHostId('srv-1')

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

function makeProjectGroup(overrides: Partial<ProjectGroup> = {}): ProjectGroup {
  return {
    id: 'pg-1',
    name: 'Personal',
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

function makeRepo(id: string, hostId?: ExecutionHostId): Repo {
  return {
    id,
    displayName: id,
    path: `/repos/${id}`,
    kind: 'git',
    badgeColor: '#6b7280',
    addedAt: 1,
    ...(hostId && hostId !== LOCAL_EXECUTION_HOST_ID ? { executionHostId: hostId } : {})
  }
}

function makeWorktree(id: string, repoId: string, overrides: Partial<Worktree> = {}): Worktree {
  return {
    id,
    repoId,
    instanceId: `${id}-inst`,
    path: `/worktrees/${id}`,
    head: 'abc123',
    branch: 'refs/heads/feat',
    isBare: false,
    isMainWorktree: false,
    displayName: 'feat-popout-polish',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 100,
    hostId: LOCAL_EXECUTION_HOST_ID,
    ...overrides
  }
}

function baseInput(
  overrides: Partial<ResolveTabWindowSidebarScopeInput> = {}
): ResolveTabWindowSidebarScopeInput {
  const repos = [makeRepo('repo-a'), makeRepo('repo-ssh', SSH_HOST)]
  const repoMap = new Map(repos.map((repo) => [repo.id, repo]))
  return {
    tabRef: null,
    botsEnabled: true,
    bots: [],
    groups: [],
    botHostListed: true,
    botHostDown: null,
    folderWorkspaces: [],
    projectGroups: [],
    worktrees: [],
    repoOf: (wt) => repoMap.get(wt.repoId),
    defaultHostId: LOCAL_EXECUTION_HOST_ID,
    discoveryCompleted: true,
    remembered: null,
    ...overrides
  }
}

describe('resolveTabWindowSidebarScope', () => {
  it('returns pending while ownership snapshot has not landed', () => {
    expect(resolveTabWindowSidebarScope(baseInput({ tabRef: null }))).toEqual({ kind: 'pending' })
  })

  it('resolves a local bot chat tab to that bot claim', () => {
    const bot = makeBot()
    const result = resolveTabWindowSidebarScope(
      baseInput({
        tabRef: { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: folderWorkspaceKey('fw-bot-1') },
        bots: [bot]
      })
    )
    expect(result).toEqual({
      kind: 'bot',
      claim: {
        kind: 'bot',
        hostId: LOCAL_EXECUTION_HOST_ID,
        homeWorkspaceKey: folderWorkspaceKey('fw-bot-1'),
        botId: 'bot-1'
      },
      name: 'Bot builder'
    })
  })

  it('resolves a paired-server bot chat tab to that server bot claim', () => {
    const remoteBot = makeBot({
      id: 'remote-bot',
      hostId: SERVER_HOST,
      name: 'Release Helper',
      folderWorkspaceId: 'fw-remote-bot'
    })
    const result = resolveTabWindowSidebarScope(
      baseInput({
        tabRef: { hostId: SERVER_HOST, workspaceKey: folderWorkspaceKey('fw-remote-bot') },
        bots: [remoteBot]
      })
    )
    expect(result).toEqual({
      kind: 'bot',
      claim: {
        kind: 'bot',
        hostId: SERVER_HOST,
        homeWorkspaceKey: folderWorkspaceKey('fw-remote-bot'),
        botId: 'remote-bot'
      },
      name: 'Release Helper'
    })
  })

  it('keeps an offline paired-server bot chat tab in bot mode when its catalog is not cached', () => {
    const result = resolveTabWindowSidebarScope(
      baseInput({
        tabRef: { hostId: SERVER_HOST, workspaceKey: folderWorkspaceKey('fw-remote-bot') },
        botHostListed: false,
        botHostDown: 'offline',
        remembered: { kind: 'bot', name: 'Release Helper' }
      })
    )
    expect(result).toEqual({
      kind: 'bot',
      claim: {
        kind: 'bot',
        hostId: SERVER_HOST,
        homeWorkspaceKey: folderWorkspaceKey('fw-remote-bot'),
        botId: ''
      },
      name: 'Release Helper'
    })
  })

  it('resolves a teammate person: chat tab to its owning bot claim', () => {
    const bot = makeBot({ id: 'bot-1', folderWorkspaceId: 'fw-bot-1' })
    const personKey = personWorkspaceKey({
      folderWorkspaceId: 'fw-bot-1',
      botId: 'bot-1',
      accountId: 'acct-2'
    })
    const result = resolveTabWindowSidebarScope(
      baseInput({
        tabRef: { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: personKey },
        bots: [bot]
      })
    )
    expect(result).toEqual({
      kind: 'bot',
      claim: {
        kind: 'bot',
        hostId: LOCAL_EXECUTION_HOST_ID,
        homeWorkspaceKey: folderWorkspaceKey('fw-bot-1'),
        botId: 'bot-1'
      },
      name: 'Bot builder'
    })
  })

  it('resolves a bot group chat tab to that group claim', () => {
    const group = makeBotGroup()
    const result = resolveTabWindowSidebarScope(
      baseInput({
        tabRef: { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: folderWorkspaceKey('fw-grp-1') },
        groups: [group]
      })
    )
    expect(result).toEqual({
      kind: 'bot',
      claim: {
        kind: 'bot',
        hostId: LOCAL_EXECUTION_HOST_ID,
        homeWorkspaceKey: folderWorkspaceKey('fw-grp-1'),
        botId: 'grp-1'
      },
      name: 'Ops room'
    })
  })

  it('waits in pending state while bot catalog is still loading for an unresolved folder tab', () => {
    expect(
      resolveTabWindowSidebarScope(
        baseInput({
          tabRef: { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: folderWorkspaceKey('fw-bot-1') },
          botHostListed: false
        })
      )
    ).toEqual({ kind: 'pending' })
  })

  it('resolves local and SSH folder workspaces with visible project groups to workspace mode', () => {
    const localFolder = makeFolder({ id: 'fw-local', projectGroupId: 'pg-local', name: 'Docs' })
    const sshFolder = makeFolder({
      id: 'fw-ssh',
      projectGroupId: 'pg-ssh',
      name: 'Remote Docs',
      connectionId: 'ssh-box'
    })
    const projectGroups = [
      makeProjectGroup({ id: 'pg-local', name: 'Local Group' }),
      makeProjectGroup({ id: 'pg-ssh', name: 'SSH Group', connectionId: 'ssh-box' })
    ]

    expect(
      resolveTabWindowSidebarScope(
        baseInput({
          tabRef: { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: folderWorkspaceKey('fw-local') },
          folderWorkspaces: [localFolder, sshFolder],
          projectGroups
        })
      )
    ).toEqual({ kind: 'workspace', name: 'Docs' })

    expect(
      resolveTabWindowSidebarScope(
        baseInput({
          tabRef: { hostId: SSH_HOST, workspaceKey: folderWorkspaceKey('fw-ssh') },
          folderWorkspaces: [localFolder, sshFolder],
          projectGroups
        })
      )
    ).toEqual({ kind: 'workspace', name: 'Remote Docs' })
  })

  it('resolves local and remote/SSH git worktrees to workspace mode', () => {
    const localWt = makeWorktree('repo-a::/tmp/feat', 'repo-a', { displayName: 'feat' })
    const sshWt = makeWorktree('repo-ssh::/srv/fix', 'repo-ssh', {
      displayName: 'remote-fix',
      hostId: SSH_HOST
    })

    expect(
      resolveTabWindowSidebarScope(
        baseInput({
          tabRef: { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: localWt.id },
          worktrees: [localWt, sshWt]
        })
      )
    ).toEqual({ kind: 'workspace', name: 'feat' })

    expect(
      resolveTabWindowSidebarScope(
        baseInput({
          tabRef: { hostId: SSH_HOST, workspaceKey: sshWt.id },
          worktrees: [localWt, sshWt]
        })
      )
    ).toEqual({ kind: 'workspace', name: 'remote-fix' })
  })

  it('resolves floating terminal tabs to floating fallback instead of empty state', () => {
    expect(
      resolveTabWindowSidebarScope(
        baseInput({
          tabRef: { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: FLOATING_TERMINAL_WORKTREE_ID }
        })
      )
    ).toEqual({ kind: 'floating' })
  })

  it('reports archived and deleted workspaces/bots cleanly without empty-filter prompts', () => {
    const archivedWt = makeWorktree('repo-a::/tmp/old', 'repo-a', {
      displayName: 'old-branch',
      isArchived: true
    })
    expect(
      resolveTabWindowSidebarScope(
        baseInput({
          tabRef: { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: archivedWt.id },
          worktrees: [archivedWt]
        })
      )
    ).toEqual({ kind: 'unavailable', reason: 'workspace-archived', label: 'old-branch' })

    const archivedFolder = makeFolder({
      id: 'fw-arch',
      projectGroupId: 'pg-1',
      name: 'Archived notes',
      isArchived: true
    })
    expect(
      resolveTabWindowSidebarScope(
        baseInput({
          tabRef: { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: folderWorkspaceKey('fw-arch') },
          folderWorkspaces: [archivedFolder],
          projectGroups: [makeProjectGroup()]
        })
      )
    ).toEqual({ kind: 'unavailable', reason: 'workspace-archived', label: 'Archived notes' })

    expect(
      resolveTabWindowSidebarScope(
        baseInput({
          tabRef: { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: 'repo-a::/tmp/gone-branch' },
          remembered: { kind: 'workspace', name: 'Gone Branch' }
        })
      )
    ).toEqual({ kind: 'unavailable', reason: 'workspace-deleted', label: 'Gone Branch' })

    expect(
      resolveTabWindowSidebarScope(
        baseInput({
          tabRef: { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: 'repo-a::/tmp/gone-branch' }
        })
      )
    ).toEqual({ kind: 'unavailable', reason: 'workspace-deleted', label: 'gone-branch' })

    expect(
      resolveTabWindowSidebarScope(
        baseInput({
          tabRef: { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: folderWorkspaceKey('fw-bot-1') },
          remembered: { kind: 'bot', name: 'Bot builder' }
        })
      )
    ).toEqual({ kind: 'unavailable', reason: 'bot-deleted', label: 'Bot builder' })

    expect(
      resolveTabWindowSidebarScope(
        baseInput({
          tabRef: {
            hostId: LOCAL_EXECUTION_HOST_ID,
            workspaceKey: personWorkspaceKey({
              folderWorkspaceId: 'fw-bot-1',
              botId: 'bot-1',
              accountId: 'acct-2'
            })
          },
          remembered: { kind: 'bot', name: 'Bot builder' }
        })
      )
    ).toEqual({ kind: 'unavailable', reason: 'bot-deleted', label: 'Bot builder' })
  })

  it('stays pending for a missing worktree before startup discovery finishes', () => {
    expect(
      resolveTabWindowSidebarScope(
        baseInput({
          tabRef: { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: 'repo-a::/tmp/loading' },
          discoveryCompleted: false
        })
      )
    ).toEqual({ kind: 'pending' })
  })
})

describe('getSidebarWorkspaceMarkerWindowKey in tab windows', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('suppresses parent-owner markers on the tab window source bot/workspace and keeps third-window markers', () => {
    const botHome = folderWorkspaceKey('fw-bot-1')
    const workerInMain = 'repo-a::/tmp/worker-main'
    const workerPoppedOut = 'repo-a::/tmp/worker-win3'
    const snapshot: WindowOwnershipSnapshot = {
      claims: [
        {
          windowKey: 'win-tab',
          windowNumber: 2,
          claims: [
            {
              kind: 'group',
              hostId: LOCAL_EXECUTION_HOST_ID,
              workspaceKey: botHome,
              groupId: 'grp-pop'
            }
          ]
        },
        {
          windowKey: 'win-3',
          windowNumber: 3,
          claims: [
            {
              kind: 'workspace',
              hostId: LOCAL_EXECUTION_HOST_ID,
              workspaceKey: workerPoppedOut
            }
          ]
        }
      ],
      ownerByWorkspace: {
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, workerPoppedOut)]: 'win-3'
      }
    }
    const lookup = buildWindowOwnershipLookup(snapshot)
    vi.stubGlobal('window', {
      api: {
        ownership: {
          windowKey: 'win-tab',
          windowKind: 'tab'
        }
      }
    })

    expect(
      getSidebarWorkspaceMarkerWindowKey(botHome, LOCAL_EXECUTION_HOST_ID, lookup, 'win-tab')
    ).toBeNull()
    expect(
      getSidebarWorkspaceMarkerWindowKey(workerInMain, LOCAL_EXECUTION_HOST_ID, lookup, 'win-tab')
    ).toBeNull()
    expect(
      getSidebarWorkspaceMarkerWindowKey(
        workerPoppedOut,
        LOCAL_EXECUTION_HOST_ID,
        lookup,
        'win-tab'
      )
    ).toBe('win-3')
    expect(
      getSidebarWorkspaceMarkerWindowKey(
        workerPoppedOut,
        LOCAL_EXECUTION_HOST_ID,
        lookup,
        MAIN_WINDOW_KEY
      )
    ).toBe('win-3')
  })
})
