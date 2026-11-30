import { describe, expect, it } from 'vitest'
import { buildAiVaultSessionProjectById } from './ai-vault-session-projects'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import type { Project } from '../../../../../../shared/project/project-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'

const CWD = 'D:\\work\\project'

function makeSession(overrides: Partial<AiVaultSession> & { id: string }): AiVaultSession {
  return {
    executionHostId: 'local',
    agent: 'claude',
    sessionId: overrides.id,
    title: 'session',
    cwd: CWD,
    branch: null,
    model: null,
    filePath: `C:\\sessions\\${overrides.id}.jsonl`,
    codexHome: null,
    createdAt: null,
    updatedAt: null,
    modifiedAt: '2026-01-01T00:00:00Z',
    messageCount: 1,
    totalTokens: 0,
    previewMessages: [],
    queuedMessageCount: 0,
    subagentTranscriptCount: 0,
    resumeCommand: '',
    subagent: null,
    ...overrides
  }
}

function makeWorktree(overrides: Partial<Worktree> & { id: string; repoId: string }): Worktree {
  return {
    path: CWD,
    head: 'abc123',
    branch: 'refs/heads/main',
    isBare: false,
    isMainWorktree: false,
    displayName: 'Workspace',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    ...overrides
  }
}

function makeProject(id: string): Project {
  return {
    id,
    displayName: `Project ${id}`,
    badgeColor: '#000',
    sourceRepoIds: [],
    createdAt: 0,
    updatedAt: 0
  }
}

function makeRepo(overrides: Partial<Repo> & { id: string }): Repo {
  return { path: CWD, displayName: 'repo', badgeColor: '#000', addedAt: 0, ...overrides }
}

const projects = [makeProject('project-a'), makeProject('project-b')]
const workspaces = [
  makeWorktree({ id: 'ws-a', repoId: 'ra', projectId: 'project-a' }),
  makeWorktree({ id: 'ws-b', repoId: 'rb', projectId: 'project-b' })
]

describe('buildAiVaultSessionProjectById', () => {
  it('attributes an Orca chat by its recorded workspace, not a same-cwd twin', () => {
    const sessions = [
      makeSession({ id: 'a', structuredSession: { sessionId: 'a', workspaceId: 'ws-a' } }),
      makeSession({ id: 'b', structuredSession: { sessionId: 'b', workspaceId: 'ws-b' } })
    ]
    const byId = buildAiVaultSessionProjectById({
      repos: [makeRepo({ id: 'ra' }), makeRepo({ id: 'rb' })],
      worktrees: workspaces,
      projectHostSetupProjection: { projects, setups: [] },
      sessions
    })
    expect(byId.get('a')?.key).toBe('project:project-a')
    expect(byId.get('b')?.key).toBe('project:project-b')
  })

  it('falls back to the folder for a removed workspace and external sessions', () => {
    const sessions = [
      makeSession({
        id: 'gone',
        structuredSession: { sessionId: 'gone', workspaceId: 'ws-deleted' }
      }),
      makeSession({ id: 'external', agent: 'zcode' })
    ]
    const byId = buildAiVaultSessionProjectById({
      repos: [makeRepo({ id: 'ra' }), makeRepo({ id: 'rb' })],
      worktrees: workspaces,
      projectHostSetupProjection: { projects, setups: [] },
      sessions
    })
    expect(byId.get('gone')?.kind).toBe('folder')
    expect(byId.get('gone')?.key).not.toBe('project:project-a')
    // An unmanaged session keeps the cwd fallback: one of the same-path workspaces wins.
    expect(byId.get('external')?.key).toBe('project:project-a')
  })
})
