import { describe, expect, it } from 'vitest'
import {
  resolveMobileAiVaultSessionResumeTarget,
  type MobileAiVaultResumeCatalog
} from './agent-history-resume-target'
import type { AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'
import type { Worktree } from '../worktree/workspace-list/workspace-list-types'

function session(overrides: Partial<AiVaultSession> = {}): AiVaultSession {
  return {
    id: 'claude:1',
    executionHostId: 'local',
    agent: 'claude',
    sessionId: 'session-1',
    title: 'Resume target',
    cwd: '/Users/ada/repo/app',
    branch: null,
    model: null,
    filePath: '/Users/ada/.claude/session.jsonl',
    codexHome: null,
    createdAt: null,
    updatedAt: null,
    modifiedAt: '2026-06-29T00:00:00.000Z',
    messageCount: 2,
    totalTokens: 10,
    previewMessages: [],
    queuedMessageCount: 0,
    subagentTranscriptCount: 0,
    resumeCommand: '',
    subagent: null,
    ...overrides
  }
}

function worktree(overrides: Partial<Worktree> & { worktreeId: string; path: string }): Worktree {
  return {
    repoId: 'local-repo',
    repo: 'orca',
    branch: 'main',
    displayName: overrides.worktreeId,
    liveTerminalCount: 0,
    hasAttachedPty: false,
    unread: false,
    isPinned: false,
    linkedPR: null,
    ...overrides
  }
}

function resolve(
  args: Omit<
    Parameters<typeof resolveMobileAiVaultSessionResumeTarget>[0],
    'catalog' | 'hostPlatform'
  > &
    Partial<MobileAiVaultResumeCatalog> & { hostPlatform?: NodeJS.Platform }
) {
  return resolveMobileAiVaultSessionResumeTarget({
    session: args.session,
    activeWorktreeId: args.activeWorktreeId,
    worktrees: args.worktrees,
    catalog: {
      repos: args.repos ?? [],
      folderWorkspaces: args.folderWorkspaces ?? [],
      projectGroups: args.projectGroups ?? []
    },
    hostPlatform: args.hostPlatform ?? 'darwin'
  })
}

describe('mobile AI Vault resume target guards', () => {
  const repos = [
    { id: 'local-repo', path: '/Users/ada/repo', connectionId: null },
    { id: 'ssh-repo', path: '/home/ada/ssh-repo', connectionId: 'builder' },
    {
      id: 'runtime-repo',
      path: '/workspace/runtime',
      connectionId: null,
      executionHostId: 'runtime:devbox' as const
    }
  ]
  const folderWorkspaces = [
    { id: 'folder-local', projectGroupId: 'group-local', folderPath: '/Users/ada/folder' },
    {
      id: 'folder-ssh',
      projectGroupId: 'group-local',
      folderPath: '/home/ada/folder',
      connectionId: 'folder-builder'
    },
    { id: 'folder-runtime', projectGroupId: 'group-runtime', folderPath: '/workspace/folder' }
  ]
  const projectGroups = [
    { id: 'group-local', parentGroupId: null, connectionId: null },
    { id: 'group-runtime', parentGroupId: null, executionHostId: 'runtime:devbox' as const }
  ]

  it('resumes a session under a reused task root in its live workspace', () => {
    const moved = worktree({ worktreeId: 'moved', path: '/new', linkedSessionPaths: ['/old'] })
    const task = worktree({ worktreeId: 'task', path: '/old/repo', taskFolderRoot: '/old' })
    const target = resolve({
      session: session({ cwd: '/old/src' }),
      activeWorktreeId: 'moved',
      worktrees: [moved, task],
      repos
    })
    expect(target).toMatchObject({ status: 'ready', worktreeId: 'task' })
  })

  const WSL_TRANSCRIPT = '\\\\wsl.localhost\\Ubuntu\\home\\ada\\.claude\\projects\\app\\s.jsonl'
  const sshSessionWorktree = worktree({
    worktreeId: 'ssh-session-wt',
    repoId: 'ssh-repo',
    path: '/home/ada/ssh-repo/feature'
  })

  it('resumes a WSL-stored session in an SSH workspace into that distro (#26818)', () => {
    const target = resolve({
      session: session({ cwd: '/home/ada/ssh-repo/feature/src', filePath: WSL_TRANSCRIPT }),
      activeWorktreeId: 'ssh-session-wt',
      worktrees: [sshSessionWorktree],
      repos
    })
    expect(target).toEqual({
      status: 'ready',
      worktreeId: 'ssh-session-wt',
      targetStatus: 'ssh',
      workspacePath: '/home/ada/ssh-repo/feature',
      terminalPlatform: null
    })
  })

  it('blocks a session scanned on another SSH host', () => {
    const target = resolve({
      session: session({
        executionHostId: 'ssh:other',
        cwd: '/home/ada/ssh-repo/feature/src',
        filePath: '/home/ada/.claude/projects/app/s.jsonl'
      }),
      activeWorktreeId: 'ssh-session-wt',
      worktrees: [sshSessionWorktree],
      repos
    })
    expect(target.status).toBe('blocked')
  })

  it('blocks SSH folder workspace targets for a host-local transcript', () => {
    const target = resolve({
      session: session({ cwd: '/home/ada/folder/src' }),
      activeWorktreeId: 'folder:folder-ssh',
      worktrees: [
        worktree({
          worktreeId: 'folder:folder-ssh',
          repoId: 'folder-workspace:group-local',
          workspaceKind: 'folder-workspace',
          path: '/home/ada/folder'
        })
      ],
      repos,
      folderWorkspaces,
      projectGroups
    })
    expect(target.status).toBe('blocked')
  })

  it('refuses a WSL transcript in a native Windows workspace (#24408)', () => {
    const target = resolve({
      session: session({ cwd: 'C:\\repo\\src', filePath: WSL_TRANSCRIPT }),
      activeWorktreeId: 'route-wt',
      worktrees: [
        worktree({ worktreeId: 'route-wt', path: 'C:\\repo', terminalPlatform: 'win32' })
      ],
      repos,
      hostPlatform: 'win32'
    })
    expect(target.status).toBe('blocked')
  })

  // #38639: a relayed WSL server answers worktree.ps and status.get from inside the distro.
  it('resumes a relayed WSL server session only when that server listed it', () => {
    const serverRoute = {
      activeWorktreeId: 'route-wt',
      worktrees: [worktree({ worktreeId: 'route-wt', path: '/home/ada/repo' })],
      repos,
      hostPlatform: 'linux' as const
    }
    const asServerListsIt = resolve({
      ...serverRoute,
      session: session({
        cwd: '/home/ada/repo',
        filePath: '/home/ada/.claude/projects/app/s.jsonl'
      })
    })
    // The Windows desktop's scan names the same transcript through its WSL share.
    const asDesktopListsIt = resolve({
      ...serverRoute,
      session: session({ cwd: '/home/ada/repo', filePath: WSL_TRANSCRIPT })
    })
    expect(asServerListsIt.status === 'ready' ? asServerListsIt.workspacePath : null).toBe(
      '/home/ada/repo'
    )
    expect(asDesktopListsIt.status).toBe('blocked')
  })

  it('attaches a session to the workspace on the host that recorded it when paths collide', () => {
    const target = resolve({
      session: session({ executionHostId: 'ssh:builder', cwd: '/srv/app/src' }),
      activeWorktreeId: null,
      worktrees: [
        worktree({ worktreeId: 'local-app', path: '/srv/app' }),
        worktree({ worktreeId: 'ssh-app', repoId: 'ssh-repo', path: '/srv/app' })
      ],
      repos
    })
    expect(target.status === 'ready' ? target.worktreeId : target.message).toBe('ssh-app')
  })
})
