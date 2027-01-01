import { describe, expect, it } from 'vitest'
import { Folder } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { findBotGroupByWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import type { Bot } from '#shared/bot-types'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { Project, ProjectHostSetup } from '#shared/project/project-types'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'
import type { ActivityBarItem } from '../../right-sidebar/activity-bar/activity-bar-buttons'
import { getDefaultRightSidebarActivityItems } from '../../right-sidebar/activity-bar/right-sidebar-default-activity-items'
import { getVisibleRightSidebarActivityItems } from '../../right-sidebar/activity-bar/right-sidebar-activity-visibility'
import {
  RIGHT_SIDEBAR_MIN_WIDTH,
  clampRightSidebarPanelWidth
} from '../../right-sidebar/layout/right-sidebar-width'
import {
  botGroupWorkspaceCandidateKey,
  getNextBotGroupFilesToggleAction,
  isBotGroupFilesPanelOpen,
  resolveBotGroupLinkedWorkspace,
  type BotGroupWorkspaceLinkSource
} from './bot-group-project-workspace'

type ListedBot = Omit<Bot, 'hostId'> & { hostId: ExecutionHostId }
type ListedBotGroup = Omit<BotGroup, 'hostId'> & {
  hostId: ExecutionHostId
  projectId?: string | null
  workspaceId?: string | null
  worktreeId?: string | null
}

function makeBot(overrides: Partial<ListedBot> & { id: string }): ListedBot {
  return {
    name: overrides.id,
    hostId: 'local',
    folder: overrides.id,
    folderWorkspaceId: `fw-${overrides.id}`,
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: false, taskComplete: false, couldNotFinish: false },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: `chat-${overrides.id}`,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

function makeGroup(overrides: Partial<ListedBotGroup> & { id: string }): ListedBotGroup {
  return {
    name: overrides.id,
    hostId: 'local',
    revision: 1,
    folder: `group-${overrides.id}`,
    folderWorkspaceId: `fw-group-${overrides.id}`,
    createdAt: 1,
    members: [],
    replyMode: { kind: 'all' },
    ...overrides
  }
}

function makeRepo(overrides: Partial<Repo> & { id: string; path: string }): Repo {
  return {
    displayName: overrides.id,
    badgeColor: '#000000',
    addedAt: 1,
    ...overrides
  }
}

function makeWorktree(
  overrides: Partial<Worktree> & { id: string; repoId: string; path: string }
): Worktree {
  return {
    displayName: overrides.id,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 100,
    head: 'abc123',
    branch: 'main',
    isBare: false,
    isMainWorktree: false,
    ...overrides
  }
}

function makeProject(overrides: Partial<Project> & { id: string; displayName: string }): Project {
  return {
    badgeColor: '#000000',
    sourceRepoIds: [],
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

function makeFolder(
  overrides: Partial<FolderWorkspace> & { id: string; folderPath: string }
): FolderWorkspace {
  return {
    projectGroupId: 'pg-1',
    name: overrides.id,
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 100,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

function makeSetup(
  overrides: Partial<ProjectHostSetup> & {
    id: string
    projectId: string
    hostId: ExecutionHostId
    repoId: string
    path: string
  }
): ProjectHostSetup {
  return {
    displayName: overrides.repoId,
    setupState: 'ready',
    setupMethod: 'imported-existing-folder',
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

describe('resolveBotGroupLinkedWorkspace', () => {
  it('resolves a directly linked worktree and refuses the group home folder itself', () => {
    const repo = makeRepo({ id: 'repo-orca', path: '/code/orca', displayName: 'orca' })
    const mainWt = makeWorktree({
      id: 'repo-orca::/code/orca',
      repoId: 'repo-orca',
      path: '/code/orca',
      displayName: 'main',
      isMainWorktree: true
    })
    const groupHome = makeFolder({
      id: 'fw-group-1',
      folderPath: '/Users/yao/.orca/bots/group-1'
    })
    const directGroup: BotGroupWorkspaceLinkSource = makeGroup({
      id: 'g-1',
      folderWorkspaceId: 'fw-group-1',
      worktreeId: mainWt.id
    })

    const resolved = resolveBotGroupLinkedWorkspace({
      group: directGroup,
      bots: [],
      projects: [],
      projectHostSetups: [],
      repos: [repo],
      worktreeBuckets: { 'repo-orca': [mainWt] },
      detectedWorktreeBuckets: {},
      folders: [groupHome]
    })

    expect(resolved.status).toBe('resolved')
    if (resolved.status === 'resolved') {
      expect(resolved.selected.worktreeId).toBe('repo-orca::/code/orca')
      expect(resolved.selected.worktreePath).toBe('/code/orca')
      expect(resolved.selected.hostId).toBe('local')
      expect(resolved.selected.runtimeEnvironmentId).toBeNull()
    }

    const selfLinked = resolveBotGroupLinkedWorkspace({
      group: makeGroup({
        id: 'g-self',
        folderWorkspaceId: 'fw-group-1',
        workspaceId: 'folder:fw-group-1'
      }),
      bots: [],
      projects: [],
      projectHostSetups: [],
      repos: [repo],
      worktreeBuckets: { 'repo-orca': [mainWt] },
      detectedWorktreeBuckets: {},
      folders: [groupHome]
    })

    expect(selfLinked).toEqual({
      status: 'unavailable',
      reason: 'no-linked-project',
      projectName: null,
      candidates: []
    })
  })

  it('resolves a linked project to its primary main worktree and supports switching candidates', () => {
    const repo = makeRepo({ id: 'repo-app', path: '/code/app', displayName: 'app' })
    const featureWt = makeWorktree({
      id: 'repo-app::/code/app-feat',
      repoId: 'repo-app',
      path: '/code/app-feat',
      displayName: 'feat-ui',
      isMainWorktree: false,
      lastActivityAt: 500
    })
    const mainWt = makeWorktree({
      id: 'repo-app::/code/app',
      repoId: 'repo-app',
      path: '/code/app',
      displayName: 'main',
      isMainWorktree: true,
      lastActivityAt: 200
    })
    const archivedWt = makeWorktree({
      id: 'repo-app::/code/app-old',
      repoId: 'repo-app',
      path: '/code/app-old',
      displayName: 'old',
      isArchived: true
    })
    const project = makeProject({
      id: 'proj-app',
      displayName: 'App Project',
      sourceRepoIds: ['repo-app']
    })
    const bot = makeBot({ id: 'bot-1', projectId: 'proj-app' })
    const group = makeGroup({
      id: 'g-app',
      members: [{ botId: 'bot-1', sessionId: 's-1' }],
      replyMode: { kind: 'bot', botId: 'bot-1' }
    })

    const initial = resolveBotGroupLinkedWorkspace({
      group,
      bots: [bot],
      projects: [project],
      projectHostSetups: [],
      repos: [repo],
      worktreeBuckets: { 'repo-app': [featureWt, archivedWt, mainWt] },
      detectedWorktreeBuckets: {},
      folders: []
    })

    expect(initial.status).toBe('resolved')
    if (initial.status === 'resolved') {
      expect(initial.projectName).toBe('App Project')
      expect(initial.selected.worktreeId).toBe('repo-app::/code/app')
      expect(initial.candidates.map((c) => c.worktreeId)).toEqual([
        'repo-app::/code/app',
        'repo-app::/code/app-feat'
      ])
    }

    const switched = resolveBotGroupLinkedWorkspace({
      group,
      bots: [bot],
      projects: [project],
      projectHostSetups: [],
      repos: [repo],
      worktreeBuckets: { 'repo-app': [featureWt, archivedWt, mainWt] },
      detectedWorktreeBuckets: {},
      folders: [],
      selectedWorktreeId: 'repo-app::/code/app-feat'
    })

    expect(switched.status).toBe('resolved')
    if (switched.status === 'resolved') {
      expect(switched.selected.worktreeId).toBe('repo-app::/code/app-feat')
      expect(switched.selected.worktreePath).toBe('/code/app-feat')
    }
  })

  it('respects paired and remote host scoping without leaking local or unrelated host workspaces', () => {
    const localRepo = makeRepo({
      id: 'repo-local',
      path: '/Users/yao/orca',
      displayName: 'orca-local',
      executionHostId: 'local'
    })
    const remoteRepo = makeRepo({
      id: 'repo-studio',
      path: '/srv/studio/orca',
      displayName: 'orca-studio',
      executionHostId: 'runtime:studio'
    })
    const otherRemoteRepo = makeRepo({
      id: 'repo-other',
      path: '/srv/other/orca',
      displayName: 'orca-other',
      executionHostId: 'runtime:other'
    })
    const localWt = makeWorktree({
      id: 'repo-local::/Users/yao/orca',
      repoId: 'repo-local',
      path: '/Users/yao/orca',
      hostId: 'local',
      isMainWorktree: true
    })
    const remoteWt = makeWorktree({
      id: 'repo-studio::/srv/studio/orca',
      repoId: 'repo-studio',
      path: '/srv/studio/orca',
      hostId: 'runtime:studio',
      runtimeOwnerEnvironmentId: 'studio',
      isMainWorktree: true
    })
    const otherRemoteWt = makeWorktree({
      id: 'repo-other::/srv/other/orca',
      repoId: 'repo-other',
      path: '/srv/other/orca',
      hostId: 'runtime:other',
      runtimeOwnerEnvironmentId: 'other',
      isMainWorktree: true
    })
    const project = makeProject({
      id: 'proj-orca',
      displayName: 'Orca',
      sourceRepoIds: ['repo-local', 'repo-studio', 'repo-other']
    })
    const setups = [
      makeSetup({
        id: 'setup-local',
        projectId: 'proj-orca',
        hostId: 'local',
        repoId: 'repo-local',
        path: '/Users/yao/orca'
      }),
      makeSetup({
        id: 'setup-studio',
        projectId: 'proj-orca',
        hostId: 'runtime:studio',
        repoId: 'repo-studio',
        path: '/srv/studio/orca'
      })
    ]
    const studioBot = makeBot({ id: 'bot-1', hostId: 'runtime:studio', projectId: 'proj-orca' })
    const localBotSameId = makeBot({ id: 'bot-1', hostId: 'local', projectId: 'proj-other' })
    const studioGroup = makeGroup({
      id: 'g-studio',
      hostId: 'runtime:studio',
      members: [{ botId: 'bot-1', sessionId: 's-studio' }]
    })

    const resolvedStudio = resolveBotGroupLinkedWorkspace({
      group: studioGroup,
      bots: [localBotSameId, studioBot],
      projects: [project],
      projectHostSetups: setups,
      repos: [localRepo, remoteRepo, otherRemoteRepo],
      worktreeBuckets: {
        'repo-local': [localWt],
        'repo-studio': [remoteWt],
        'repo-other': [otherRemoteWt]
      },
      detectedWorktreeBuckets: {},
      folders: []
    })

    expect(resolvedStudio.status).toBe('resolved')
    if (resolvedStudio.status === 'resolved') {
      expect(resolvedStudio.selected.worktreeId).toBe('repo-studio::/srv/studio/orca')
      expect(resolvedStudio.selected.hostId).toBe('runtime:studio')
      expect(resolvedStudio.selected.runtimeEnvironmentId).toBe('studio')
      expect(resolvedStudio.candidates.map((c) => c.worktreeId)).toEqual([
        'repo-studio::/srv/studio/orca'
      ])
    }

    // When the paired host has no available checkout, never leak the local workspace.
    const unavailableStudio = resolveBotGroupLinkedWorkspace({
      group: studioGroup,
      bots: [localBotSameId, studioBot],
      projects: [project],
      projectHostSetups: setups,
      repos: [localRepo, remoteRepo],
      worktreeBuckets: { 'repo-local': [localWt], 'repo-studio': [] },
      detectedWorktreeBuckets: {},
      folders: []
    })

    expect(unavailableStudio).toEqual({
      status: 'unavailable',
      reason: 'workspace-unavailable',
      projectName: 'Orca',
      candidates: []
    })
  })

  it('resolves SSH project workspaces for local groups and TaskFolder workspaces for projects', () => {
    const sshRepo = makeRepo({
      id: 'repo-ssh',
      path: '/home/dev/api',
      displayName: 'api-ssh',
      connectionId: 'devbox',
      executionHostId: 'ssh:devbox'
    })
    const sshWt = makeWorktree({
      id: 'repo-ssh::/home/dev/api',
      repoId: 'repo-ssh',
      path: '/home/dev/api',
      hostId: 'ssh:devbox',
      isMainWorktree: true
    })
    const taskFolder = makeFolder({
      id: 'fw-task-1',
      projectId: 'proj-multi',
      folderPath: '/code/multi-task',
      name: 'Multi task'
    })
    const sshProject = makeProject({
      id: 'proj-ssh',
      displayName: 'API SSH',
      sourceRepoIds: ['repo-ssh']
    })
    const multiProject = makeProject({
      id: 'proj-multi',
      displayName: 'Multi Project',
      sourceRepoIds: []
    })

    const sshResolved = resolveBotGroupLinkedWorkspace({
      group: makeGroup({
        id: 'g-ssh',
        members: [{ botId: 'b-ssh', sessionId: 's-ssh' }]
      }),
      bots: [makeBot({ id: 'b-ssh', projectId: 'proj-ssh' })],
      projects: [sshProject],
      projectHostSetups: [],
      repos: [sshRepo],
      worktreeBuckets: { 'repo-ssh': [sshWt] },
      detectedWorktreeBuckets: {},
      folders: []
    })

    expect(sshResolved.status).toBe('resolved')
    if (sshResolved.status === 'resolved') {
      expect(sshResolved.selected.worktreeId).toBe('repo-ssh::/home/dev/api')
      expect(sshResolved.selected.hostId).toBe('ssh:devbox')
      expect(sshResolved.selected.connectionId).toBe('devbox')
    }

    const folderResolved = resolveBotGroupLinkedWorkspace({
      group: makeGroup({
        id: 'g-folder',
        members: [{ botId: 'b-multi', sessionId: 's-multi' }]
      }),
      bots: [makeBot({ id: 'b-multi', projectId: 'proj-multi' })],
      projects: [multiProject],
      projectHostSetups: [],
      repos: [],
      worktreeBuckets: {},
      detectedWorktreeBuckets: {},
      folders: [taskFolder]
    })

    expect(folderResolved.status).toBe('resolved')
    if (folderResolved.status === 'resolved') {
      expect(folderResolved.selected.worktreeId).toBe('folder:fw-task-1')
      expect(folderResolved.selected.worktreePath).toBe('/code/multi-task')
    }
  })

  it('switches cleanly between group A, group B, and unlinked group C with no stale spillover', () => {
    const repoX = makeRepo({ id: 'repo-x', path: '/code/x', displayName: 'x' })
    const repoY = makeRepo({ id: 'repo-y', path: '/code/y', displayName: 'y' })
    const wtX = makeWorktree({
      id: 'repo-x::/code/x',
      repoId: 'repo-x',
      path: '/code/x',
      isMainWorktree: true
    })
    const wtY = makeWorktree({
      id: 'repo-y::/code/y',
      repoId: 'repo-y',
      path: '/code/y',
      isMainWorktree: true
    })
    const projX = makeProject({ id: 'proj-x', displayName: 'Project X', sourceRepoIds: ['repo-x'] })
    const projY = makeProject({ id: 'proj-y', displayName: 'Project Y', sourceRepoIds: ['repo-y'] })
    const bots = [
      makeBot({ id: 'bot-x', projectId: 'proj-x' }),
      makeBot({ id: 'bot-y', projectId: 'proj-y' }),
      makeBot({ id: 'bot-none' })
    ]
    const shared = {
      bots,
      projects: [projX, projY],
      projectHostSetups: [],
      repos: [repoX, repoY],
      worktreeBuckets: { 'repo-x': [wtX], 'repo-y': [wtY] },
      detectedWorktreeBuckets: {},
      folders: []
    }

    const resA = resolveBotGroupLinkedWorkspace({
      ...shared,
      group: makeGroup({ id: 'g-a', members: [{ botId: 'bot-x', sessionId: 's-a' }] })
    })
    const resB = resolveBotGroupLinkedWorkspace({
      ...shared,
      group: makeGroup({ id: 'g-b', members: [{ botId: 'bot-y', sessionId: 's-b' }] })
    })
    const resC = resolveBotGroupLinkedWorkspace({
      ...shared,
      group: makeGroup({ id: 'g-c', members: [{ botId: 'bot-none', sessionId: 's-c' }] })
    })

    expect(resA.status === 'resolved' ? resA.selected.worktreeId : null).toBe('repo-x::/code/x')
    expect(resB.status === 'resolved' ? resB.selected.worktreeId : null).toBe('repo-y::/code/y')
    expect(resC).toEqual({
      status: 'unavailable',
      reason: 'no-linked-project',
      projectName: null,
      candidates: []
    })
  })

  it('keeps duplicate repo ids distinct by host regardless of catalog ordering', () => {
    const repoA = makeRepo({
      id: 'shared-repo',
      path: '/srv/a/repo',
      displayName: 'repo-a',
      executionHostId: 'runtime:a'
    })
    const repoB = makeRepo({
      id: 'shared-repo',
      path: '/srv/b/repo',
      displayName: 'repo-b',
      executionHostId: 'runtime:b'
    })
    const wtA = makeWorktree({
      id: 'shared-repo::/srv/a/repo',
      repoId: 'shared-repo',
      path: '/srv/a/repo',
      hostId: 'runtime:a',
      runtimeOwnerEnvironmentId: 'a',
      isMainWorktree: true
    })
    const wtB = makeWorktree({
      id: 'shared-repo::/srv/b/repo',
      repoId: 'shared-repo',
      path: '/srv/b/repo',
      hostId: 'runtime:b',
      runtimeOwnerEnvironmentId: 'b',
      isMainWorktree: true
    })
    const project = makeProject({
      id: 'proj-shared',
      displayName: 'Shared Repo Project',
      sourceRepoIds: ['shared-repo']
    })
    const botA = makeBot({ id: 'bot-a', hostId: 'runtime:a', projectId: 'proj-shared' })
    const groupA = makeGroup({
      id: 'g-a',
      hostId: 'runtime:a',
      members: [{ botId: 'bot-a', sessionId: 's-a' }]
    })

    for (const repos of [
      [repoA, repoB],
      [repoB, repoA]
    ]) {
      const resolved = resolveBotGroupLinkedWorkspace({
        group: groupA,
        bots: [botA],
        projects: [project],
        projectHostSetups: [],
        repos,
        worktreeBuckets: { 'shared-repo': [wtA, wtB] },
        detectedWorktreeBuckets: {},
        folders: []
      })
      expect(resolved.status).toBe('resolved')
      if (resolved.status === 'resolved') {
        expect(resolved.selected.hostId).toBe('runtime:a')
        expect(resolved.selected.worktreeId).toBe('shared-repo::/srv/a/repo')
        expect(resolved.selected.label).toContain('repo-a')
      }
    }
  })

  it('disambiguates twin workspace candidates by host-qualified selection key', () => {
    const localFolder = makeFolder({
      id: 'shared-folder',
      projectId: 'proj-twin',
      folderPath: '/code/twin',
      name: 'Twin local',
      executionHostId: 'local'
    })
    const sshFolder = makeFolder({
      id: 'shared-folder',
      projectId: 'proj-twin',
      folderPath: '/srv/twin',
      name: 'Twin ssh',
      connectionId: 'box',
      executionHostId: 'ssh:box'
    })
    const project = makeProject({
      id: 'proj-twin',
      displayName: 'Twin Project',
      sourceRepoIds: []
    })
    const bot = makeBot({ id: 'bot-local', hostId: 'local', projectId: 'proj-twin' })
    const group = makeGroup({
      id: 'g-twin',
      hostId: 'local',
      members: [{ botId: 'bot-local', sessionId: 's-twin' }]
    })

    const sshKey = botGroupWorkspaceCandidateKey({
      hostId: 'ssh:box',
      worktreeId: 'folder:shared-folder'
    })
    const resolved = resolveBotGroupLinkedWorkspace({
      group,
      bots: [bot],
      projects: [project],
      projectHostSetups: [],
      repos: [],
      worktreeBuckets: {},
      detectedWorktreeBuckets: {},
      folders: [localFolder, sshFolder],
      selectedWorkspaceKey: sshKey
    })

    expect(resolved.status).toBe('resolved')
    if (resolved.status === 'resolved') {
      expect(resolved.candidates).toHaveLength(2)
      expect(resolved.selected.hostId).toBe('ssh:box')
      expect(resolved.selected.worktreePath).toBe('/srv/twin')
    }
  })

  it('scopes bot group workspace lookup by execution host when local and paired share an id', () => {
    const localGroup = makeGroup({
      id: 'group-local',
      hostId: 'local',
      folderWorkspaceId: 'fw-shared'
    })
    const pairedGroup = makeGroup({
      id: 'group-paired',
      hostId: 'runtime:studio',
      folderWorkspaceId: 'fw-shared'
    })
    // Local group is listed first (matching reflatten ordering).
    const groups = [localGroup, pairedGroup]

    expect(findBotGroupByWorkspace(groups, 'folder:fw-shared', 'runtime:studio')?.id).toBe(
      'group-paired'
    )
    expect(findBotGroupByWorkspace(groups, 'folder:fw-shared', 'local')?.id).toBe('group-local')
    expect(findBotGroupByWorkspace(groups, 'folder:fw-shared', 'runtime:other')).toBeNull()
  })

  it('does not surface unstamped local worktrees as bogus SSH candidates when local and SSH share a repo id', () => {
    const localRepo = makeRepo({
      id: 'repo-shared',
      path: '/code/shared',
      displayName: 'shared-local',
      executionHostId: 'local'
    })
    const sshRepo = makeRepo({
      id: 'repo-shared',
      path: '/srv/shared',
      displayName: 'shared-ssh',
      connectionId: 'devbox',
      executionHostId: 'ssh:devbox'
    })
    const unstampedLocalWt = makeWorktree({
      id: 'repo-shared::/code/shared',
      repoId: 'repo-shared',
      path: '/code/shared',
      isMainWorktree: true
    })
    const stampedSshWt = makeWorktree({
      id: 'repo-shared::/srv/shared',
      repoId: 'repo-shared',
      path: '/srv/shared',
      hostId: 'ssh:devbox',
      isMainWorktree: true
    })
    const project = makeProject({
      id: 'proj-shared-ssh',
      displayName: 'Shared SSH',
      sourceRepoIds: ['repo-shared']
    })
    const bot = makeBot({ id: 'bot-local', hostId: 'local', projectId: 'proj-shared-ssh' })
    const group = makeGroup({
      id: 'g-shared-ssh',
      hostId: 'local',
      members: [{ botId: 'bot-local', sessionId: 's-shared-ssh' }]
    })

    const resolved = resolveBotGroupLinkedWorkspace({
      group,
      bots: [bot],
      projects: [project],
      projectHostSetups: [],
      repos: [localRepo, sshRepo],
      worktreeBuckets: { 'repo-shared': [unstampedLocalWt, stampedSshWt] },
      detectedWorktreeBuckets: {},
      folders: []
    })

    expect(resolved.status).toBe('resolved')
    if (resolved.status === 'resolved') {
      expect(resolved.candidates.map((c) => `${c.hostId}:${c.worktreeId}`)).toEqual([
        'local:repo-shared::/code/shared',
        'ssh:devbox:repo-shared::/srv/shared'
      ])
    }
  })
})

describe('bot group right-sidebar Files visibility, toggle, and width clamping', () => {
  it('exposes Home, Files, and pluginKey panels on bot group homes while hiding unrelated workspace tabs', () => {
    const items = getDefaultRightSidebarActivityItems({
      t: translate,
      explorerShortcut: '',
      sourceControlShortcut: '',
      checksShortcut: '',
      portsShortcut: '',
      isBot: false,
      showsHomeTab: true
    })
    const pluginWithoutOnBotPage: ActivityBarItem = {
      id: 'plugin:acme/panel',
      pluginKey: 'acme',
      icon: Folder,
      title: 'Acme Panel',
      shortcut: ''
    }

    const visible = getVisibleRightSidebarActivityItems([...items, pluginWithoutOnBotPage], {
      isFolder: true,
      isFolderWorkspace: true,
      hasRemoteHost: false,
      isBot: false,
      isGroupHome: true
    })

    expect(visible.map((item) => item.id)).toEqual([
      'bot-activity',
      'explorer',
      'plugin:acme/panel'
    ])
    expect(visible.find((item) => item.id === 'explorer')?.labeledTab).toBe(true)
    expect(visible.find((item) => item.id === 'explorer')?.title).toBe('Files')
  })

  it('computes open/close toggle state transitions for the group Files button', () => {
    expect(
      isBotGroupFilesPanelOpen({
        rightSidebarOpen: false,
        rightSidebarEffectiveTab: 'explorer',
        rightSidebarTab: 'explorer'
      })
    ).toBe(false)
    expect(
      getNextBotGroupFilesToggleAction({
        rightSidebarOpen: false,
        rightSidebarEffectiveTab: 'explorer',
        rightSidebarTab: 'explorer'
      })
    ).toBe('open-explorer')

    expect(
      isBotGroupFilesPanelOpen({
        rightSidebarOpen: true,
        rightSidebarEffectiveTab: 'bot-activity',
        rightSidebarTab: 'explorer'
      })
    ).toBe(false)
    expect(
      getNextBotGroupFilesToggleAction({
        rightSidebarOpen: true,
        rightSidebarEffectiveTab: 'bot-activity',
        rightSidebarTab: 'explorer'
      })
    ).toBe('open-explorer')

    expect(
      isBotGroupFilesPanelOpen({
        rightSidebarOpen: true,
        rightSidebarEffectiveTab: 'explorer',
        rightSidebarTab: 'explorer'
      })
    ).toBe(true)
    expect(
      getNextBotGroupFilesToggleAction({
        rightSidebarOpen: true,
        rightSidebarEffectiveTab: 'explorer',
        rightSidebarTab: 'explorer'
      })
    ).toBe('close')

    // Falls back to stored rightSidebarTab while the lazy sidebar has not yet published effectiveTab.
    expect(
      isBotGroupFilesPanelOpen({
        rightSidebarOpen: true,
        rightSidebarEffectiveTab: null,
        rightSidebarTab: 'explorer'
      })
    ).toBe(true)
  })

  it('clamps right sidebar panel width within min width and remaining viewport space', () => {
    expect(clampRightSidebarPanelWidth(120, 1280, 260)).toBe(RIGHT_SIDEBAR_MIN_WIDTH)
    expect(clampRightSidebarPanelWidth(900, 1280, 260)).toBe(700)
    expect(clampRightSidebarPanelWidth(360, 1280, 260)).toBe(360)
    expect(clampRightSidebarPanelWidth(360, 500, 260)).toBe(RIGHT_SIDEBAR_MIN_WIDTH)
    expect(clampRightSidebarPanelWidth(2500, null, 260)).toBe(2000)
  })
})
