import { describe, expect, it } from 'vitest'
import type { Project, ProjectHostSetup } from '#shared/project/project-types'
import type { Repo } from '#shared/repository/repo-types'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import {
  resolveActivityBotProjectFallback,
  resolveBotProjectGroup
} from './activity-bot-project-resolution'
import { threadMatchesActivityScope } from './activity-scope-filter'
import { buildActivityThreadGroups } from './activity-thread-grouping'

function makeRepo(id: string, displayName: string, connectionId: string | null = null): Repo {
  return {
    id,
    path: `/projects/${displayName}`,
    displayName,
    badgeColor: 'var(--muted-foreground)',
    connectionId,
    addedAt: 0
  }
}

function makeProject(partial: Partial<Project> & Pick<Project, 'id' | 'displayName'>): Project {
  return {
    badgeColor: 'var(--muted-foreground)',
    sourceRepoIds: [],
    createdAt: 0,
    updatedAt: 0,
    ...partial
  }
}

function makeThread(paneKey: string, worktreeId: string, repo: Repo | null): AgentPaneThread {
  return {
    paneKey,
    paneTitle: paneKey,
    worktree: {
      id: worktreeId,
      repoId: repo?.id ?? 'folder-workspace',
      path: `/workspaces/${worktreeId}`,
      head: 'abc123',
      branch: 'main',
      isBare: false,
      isMainWorktree: false,
      displayName: worktreeId,
      comment: '',
      linkedIssue: null,
      linkedPR: null,
      linkedLinearIssue: null,
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 0
    },
    repo,
    tab: {
      id: `tab-${paneKey}`,
      ptyId: null,
      worktreeId,
      title: paneKey,
      customTitle: null,
      color: null,
      sortOrder: 0,
      createdAt: 0
    },
    agentType: 'codex',
    currentAgentState: 'working',
    currentAgentEntry: null,
    responsePreview: '',
    latestTimestamp: 0,
    latestEvent: null,
    events: [],
    unread: false
  }
}

describe('activity bot project grouping', () => {
  it('merges a bot bound to a repo-backed project into the same group as that project repo', () => {
    const repo = makeRepo('repo-web', 'acme-web')
    const repoMap = new Map([[repo.id, repo]])
    const projects = [
      makeProject({ id: 'proj-web', displayName: 'Acme Web', sourceRepoIds: ['repo-web'] })
    ]
    const gitThread = makeThread('git-1', 'wt-1', repo)
    const botThread = makeThread('bot-1', 'folder-bot-1', null)

    const groups = buildActivityThreadGroups(
      [gitThread, botThread],
      'project',
      undefined,
      (thread) =>
        thread.paneKey === 'bot-1'
          ? resolveActivityBotProjectFallback({
              bot: { hostId: 'local', projectId: 'proj-web' },
              projects,
              projectHostSetups: [],
              repoMap
            })
          : null
    )

    expect(
      groups.map((g) => ({ key: g.key, label: g.label, ids: g.threads.map((t) => t.paneKey) }))
    ).toEqual([{ key: 'project:repo-web', label: 'acme-web', ids: ['git-1', 'bot-1'] }])
  })

  it('prefers the project host setup repo matching the bot hostId', () => {
    const localRepo = makeRepo('repo-local', 'acme-web')
    const sshRepo = makeRepo('repo-ssh', 'acme-web-ssh', 'ssh-1')
    const repoMap = new Map([
      [localRepo.id, localRepo],
      [sshRepo.id, sshRepo]
    ])
    const projects = [
      makeProject({
        id: 'proj-multi',
        displayName: 'Acme Web',
        sourceRepoIds: ['repo-local', 'repo-ssh']
      })
    ]
    const setups: ProjectHostSetup[] = [
      {
        id: 'setup-ssh',
        projectId: 'proj-multi',
        hostId: 'ssh:ssh-1',
        repoId: 'repo-ssh',
        path: '/srv/acme-web',
        displayName: 'acme-web-ssh',
        connectionId: 'ssh-1',
        setupState: 'ready',
        setupMethod: 'cloned',
        createdAt: 0,
        updatedAt: 0
      },
      {
        id: 'setup-local',
        projectId: 'proj-multi',
        hostId: 'local',
        repoId: 'repo-local',
        path: '/projects/acme-web',
        displayName: 'acme-web',
        connectionId: null,
        setupState: 'ready',
        setupMethod: 'imported-existing-folder',
        createdAt: 0,
        updatedAt: 0
      }
    ]

    expect(
      resolveBotProjectGroup({
        bot: { hostId: 'local', projectId: 'proj-multi' },
        projects,
        projectHostSetups: setups,
        repoMap
      })
    ).toEqual({
      key: 'project:repo-local',
      label: 'acme-web',
      repoIds: ['repo-local', 'repo-ssh']
    })
  })

  it('groups a bot bound to a repoless project under project-record:<id>', () => {
    expect(
      resolveActivityBotProjectFallback({
        bot: { hostId: 'local', projectId: 'proj-notes' },
        projects: [makeProject({ id: 'proj-notes', displayName: 'Ops Notes', isStandalone: true })],
        projectHostSetups: [],
        repoMap: new Map()
      })
    ).toEqual({ key: 'project-record:proj-notes', label: 'Ops Notes' })
  })

  it('groups unbound or stale-project bots under Bots and leaves non-bot threads in Unknown project', () => {
    const staleBotThread = makeThread('bot-stale', 'folder-bot-stale', null)
    const unboundBotThread = makeThread('bot-free', 'folder-bot-free', null)
    const plainFolderThread = makeThread('plain', 'folder-plain', null)

    const groups = buildActivityThreadGroups(
      [staleBotThread, unboundBotThread, plainFolderThread],
      'project',
      undefined,
      (thread) => {
        if (thread.paneKey === 'bot-stale') {
          return resolveActivityBotProjectFallback({
            bot: { hostId: 'local', projectId: 'deleted-project' },
            projects: [],
            projectHostSetups: [],
            repoMap: new Map()
          })
        }
        if (thread.paneKey === 'bot-free') {
          return resolveActivityBotProjectFallback({
            bot: { hostId: 'local', projectId: undefined },
            projects: [],
            projectHostSetups: [],
            repoMap: new Map()
          })
        }
        return null
      }
    )

    expect(
      groups.map((g) => ({ key: g.key, label: g.label, ids: g.threads.map((t) => t.paneKey) }))
    ).toEqual([
      { key: 'project:bots', label: 'Bots', ids: ['bot-stale', 'bot-free'] },
      { key: 'project:unknown', label: 'Unknown project', ids: ['plain'] }
    ])
  })

  it('retains a bot thread in project scope filters when its bound project matches a selected repo', () => {
    const botMatch = makeThread('bot-match', 'folder-1', null)
    const botOther = makeThread('bot-other', 'folder-2', null)
    const botUnbound = makeThread('bot-unbound', 'folder-3', null)
    const scope = {
      visibleHostIds: null,
      filterRepoIds: ['repo-web'],
      defaultHostId: 'local' as const,
      hideWorkspacesFromOtherDevices: false,
      pairedDeviceIdsByEnvironment: new Map<string, string>(),
      hideAutomationGeneratedWorkspaces: false,
      hideCliCreatedWorkspaces: false,
      resolveBotProjectRepoIds: (thread: Pick<AgentPaneThread, 'worktree' | 'repo'>) => {
        if (thread.worktree.id === 'folder-1') {
          return ['repo-web']
        }
        if (thread.worktree.id === 'folder-2') {
          return ['repo-api']
        }
        return null
      }
    }

    expect(threadMatchesActivityScope(botMatch, scope)).toBe(true)
    expect(threadMatchesActivityScope(botOther, scope)).toBe(false)
    expect(threadMatchesActivityScope(botUnbound, scope)).toBe(false)
  })
})
