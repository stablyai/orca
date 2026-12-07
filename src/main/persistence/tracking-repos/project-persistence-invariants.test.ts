import { describe, expect, it } from 'vitest'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { Bot } from '../../../shared/bot-types'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import type { Project } from '../../../shared/project/project-types'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import type { Repo } from '../../../shared/repository/repo-types'
import { resolveBotProjectContext } from '../../../shared/bots/bot-project-context'
import { mergeProjectHostSetupCompatibilityState } from './project-host-compatibility'
import { mergeProjectCompatibilityProject } from '../../../shared/project/catalog/project-compatibility-merge'
import { ProjectHostPersistenceOperations } from './project-host-operations'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'

function makeRepo(overrides: Partial<Repo> = {}): Repo {
  return {
    id: 'repo-1',
    path: '/tmp/repo-1',
    displayName: 'repo-1',
    badgeColor: '#146c54',
    addedAt: 1000,
    ...overrides
  }
}

function makeBot(id: string, projectId?: string): Bot {
  return {
    id,
    name: id,
    hostId: 'local',
    folder: id,
    folderWorkspaceId: `folder-${id}`,
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: null,
    createdAt: 1000,
    updatedAt: 1000,
    ...(projectId ? { projectId } : {})
  }
}

function makeAutomation(): Automation {
  return {
    id: 'automation-1',
    name: 'Daily check',
    prompt: 'Check the project',
    precheck: null,
    agentId: 'claude',
    runContext: {
      kind: 'workspace-run',
      projectId: 'repo:repo-1',
      hostId: 'local',
      projectHostSetupId: 'setup-local',
      repoId: 'repo-1',
      path: '/tmp/repo-1'
    },
    projectId: 'repo-1',
    executionTargetType: 'local',
    executionTargetId: 'local',
    schedulerOwner: 'local_host_service',
    workspaceMode: 'new_per_run',
    workspaceId: null,
    baseBranch: null,
    reuseSession: false,
    timezone: 'UTC',
    rrule: 'FREQ=DAILY',
    dtstart: 1000,
    enabled: true,
    nextRunAt: 1000,
    missedRunPolicy: 'run_once_within_grace',
    missedRunGraceMinutes: 30,
    createdAt: 1000,
    updatedAt: 1000
  }
}

describe('Project persistence invariants', () => {
  it('preserves standalone repoless projects across repo projection sync', () => {
    const standalone: Project = {
      id: 'proj_repoless',
      displayName: 'Research Hub',
      badgeColor: '#1e56a0',
      shortCode: 'RSH',
      isStandalone: true,
      members: [],
      config: { instructionsPath: 'AGENTS.md' },
      configUpdatedAt: 2000,
      sourceRepoIds: [],
      createdAt: 1500,
      updatedAt: 2000
    }

    const merged = mergeProjectHostSetupCompatibilityState(
      { projects: [standalone], projectHostSetups: [] },
      [makeRepo()]
    )

    expect(merged.projects.find((p) => p.id === 'proj_repoless')).toEqual(standalone)
    expect(merged.projects.some((p) => p.id === 'repo:repo-1')).toBe(true)
  })

  it('carries user-authored members, config, and shortCode through repo->github identity succession', () => {
    const prior: Project = {
      id: 'repo:repo-1',
      displayName: 'acme',
      badgeColor: '#146c54',
      shortCode: 'ACME',
      members: [{ id: 'm1', displayName: 'api', kind: 'git', repoId: 'repo-1' }],
      config: { secretDeclarations: [{ name: 'DATABASE_URL', required: true }] },
      configUpdatedAt: 5000,
      sourceRepoIds: ['repo-1'],
      createdAt: 1000,
      updatedAt: 5000
    }

    const promotedRepo = makeRepo({
      id: 'repo-1',
      upstream: { owner: 'acme', repo: 'api' }
    })

    const merged = mergeProjectHostSetupCompatibilityState(
      { projects: [prior], projectHostSetups: [] },
      [promotedRepo]
    )

    const promoted = merged.projects.find((p) => p.id === 'github:acme/api')
    expect(promoted).toBeDefined()
    expect(promoted?.shortCode).toBe('ACME')
    expect(promoted?.members).toEqual(prior.members)
    expect(promoted?.config).toEqual(prior.config)
    expect(promoted?.configUpdatedAt).toBe(5000)
  })

  it('remaps current project references while preserving standalone bot behavior', () => {
    const prior: Project = {
      id: 'repo:repo-1',
      displayName: 'acme',
      badgeColor: '#146c54',
      sourceRepoIds: ['repo-1'],
      createdAt: 1000,
      updatedAt: 1000
    }
    const folderWorkspace: FolderWorkspace = {
      id: 'folder-workspace-1',
      projectGroupId: 'group-1',
      projectId: prior.id,
      name: 'Task folder',
      folderPath: '/tmp/task-folder',
      linkedTask: null,
      comment: '',
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 1000,
      createdAt: 1000,
      updatedAt: 1000
    }
    const worktreeMeta: WorktreeMeta = {
      projectId: prior.id,
      displayName: 'feature',
      comment: '',
      linkedIssue: null,
      linkedPR: null,
      linkedLinearIssue: null,
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 1000,
      automationProvenance: {
        kind: 'created-by-automation',
        automationId: 'automation-1',
        automationNameSnapshot: 'Daily check',
        automationRunId: 'run-1',
        automationRunTitleSnapshot: 'Daily check',
        createdAt: 1000,
        executionTargetType: 'local',
        executionTargetId: 'local',
        projectId: prior.id
      }
    }

    const merged = mergeProjectHostSetupCompatibilityState(
      {
        projects: [prior],
        projectHostSetups: [],
        bots: [makeBot('bound', prior.id), makeBot('standalone')],
        automations: [makeAutomation()],
        folderWorkspaces: [folderWorkspace],
        worktreeMeta: { 'repo-1::/tmp/feature': worktreeMeta }
      },
      [makeRepo({ id: 'repo-1', upstream: { owner: 'acme', repo: 'api' } })]
    )

    const promotedId = 'github:acme/api'
    expect(merged.bots).toHaveLength(2)
    const boundBot = merged.bots?.find((bot) => bot.id === 'bound')
    const standaloneBot = merged.bots?.find((bot) => bot.id === 'standalone')
    expect(boundBot?.projectId).toBe(promotedId)
    expect(standaloneBot?.projectId).toBeUndefined()
    expect(
      resolveBotProjectContext({
        bot: standaloneBot ?? {},
        projects: merged.projects,
        isOwnerTurn: true
      }).mode
    ).toBe('standalone')
    expect(merged.automations?.[0]?.runContext?.projectId).toBe(promotedId)
    // This deprecated automation field is a repo ID, not the logical Project ID.
    expect(merged.automations?.[0]?.projectId).toBe('repo-1')
    expect(merged.folderWorkspaces?.[0]?.projectId).toBe(promotedId)
    expect(merged.worktreeMeta?.['repo-1::/tmp/feature']?.projectId).toBe(promotedId)
    expect(merged.worktreeMeta?.['repo-1::/tmp/feature']?.automationProvenance?.projectId).toBe(
      promotedId
    )
  })

  it('allows multiple member setups on the same (projectId, hostId) without dropping member 2', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ProjectHostPersistenceOperations only accesses repos, projects, and projectHostSetups in this test
    const state = {
      repos: [makeRepo({ id: 'repo-1' })],
      projects: [],
      projectHostSetups: []
    } as unknown as PersistedState

    const ops = new ProjectHostPersistenceOperations({
      state,
      gitUsernameCache: new Map(),
      bumpLocalWorktreeScanGeneration: () => {},
      hydrateRepo: (r) => r,
      updateRepoBackedProjectHostSetup: () => null,
      updateIndependentProjectHostSetup: (s) => s,
      removeProjectForHost: () => {},
      scheduleSave: () => {}
    })

    const project = ops.createProject({
      id: 'proj_multi',
      displayName: 'Fullstack',
      members: [
        { id: 'mem-api', displayName: 'api', kind: 'git' },
        { id: 'mem-web', displayName: 'web', kind: 'git' }
      ]
    })

    const setup1 = ops.createProjectHostSetup({
      projectId: project.id,
      memberId: 'mem-api',
      hostId: 'local',
      path: '/tmp/api'
    })
    const setup2 = ops.createProjectHostSetup({
      projectId: project.id,
      memberId: 'mem-web',
      hostId: 'local',
      path: '/tmp/web'
    })

    expect(setup1?.setup.memberId).toBe('mem-api')
    expect(setup2?.setup.memberId).toBe('mem-web')
    expect(state.projectHostSetups).toHaveLength(2)

    const synced = mergeProjectHostSetupCompatibilityState(state, state.repos)
    const multiSetups = synced.projectHostSetups.filter((s) => s.projectId === 'proj_multi')
    expect(multiSetups.map((s) => s.memberId)).toEqual(['mem-api', 'mem-web'])
  })

  it('prevents a stale host overlay from clobbering newer portable config in cross-host merge', () => {
    const newer: Project = {
      id: 'github:acme/app',
      displayName: 'app',
      badgeColor: '#146c54',
      shortCode: 'APP',
      config: { agentDefaults: { model: 'claude-fable-5-2' } },
      configUpdatedAt: 9000,
      sourceRepoIds: ['r1'],
      createdAt: 1000,
      updatedAt: 9000
    }
    const staleOverlay: Project = {
      id: 'github:acme/app',
      displayName: 'app',
      badgeColor: '#146c54',
      shortCode: 'OLD',
      config: { agentDefaults: { model: 'old-model' } },
      configUpdatedAt: 3000,
      sourceRepoIds: ['r2'],
      createdAt: 1000,
      updatedAt: 9500
    }

    const merged = mergeProjectCompatibilityProject(newer, staleOverlay)
    expect(merged.shortCode).toBe('APP')
    expect(merged.config).toEqual({ agentDefaults: { model: 'claude-fable-5-2' } })
    expect(merged.configUpdatedAt).toBe(9000)
    expect(merged.sourceRepoIds).toEqual(['r1', 'r2'])
  })
})
