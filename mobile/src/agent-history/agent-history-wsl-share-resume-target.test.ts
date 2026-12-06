import { describe, expect, it } from 'vitest'
import { resolveMobileAiVaultSessionResumeTarget } from './agent-history-resume-target'
import type { AiVaultSession } from '../../../src/shared/ai-vault/contracts/ai-vault-types'
import type { Worktree } from '../worktree/workspace-list/workspace-list-types'

// Shapes a Windows desktop sends for a project opened from its WSL share: worktree.ps paths are
// \\wsl.localhost UNC paths, aiVault.listSessions names the transcript through the same share.
const WSL_WORKTREE = '\\\\wsl.localhost\\Ubuntu\\home\\ada\\Projects\\app'
const WSL_TRANSCRIPT = '\\\\wsl.localhost\\Ubuntu\\home\\ada\\.claude\\projects\\app\\s.jsonl'
const WINDOWS_TRANSCRIPT = 'C:\\Users\\ada\\.claude\\projects\\app\\s.jsonl'

function session(filePath: string): AiVaultSession {
  return {
    id: 'claude:1',
    executionHostId: 'local',
    agent: 'claude',
    sessionId: 'session-1',
    title: 'Resume target',
    cwd: '/home/ada/Projects/app',
    branch: null,
    model: null,
    filePath,
    codexHome: null,
    createdAt: null,
    updatedAt: null,
    modifiedAt: '2026-12-06T00:00:00.000Z',
    messageCount: 2,
    totalTokens: 10,
    previewMessages: [],
    queuedMessageCount: 0,
    subagentTranscriptCount: 0,
    resumeCommand: '',
    subagent: null
  }
}

function resolve(filePath: string, terminalPlatform: NodeJS.Platform, path = WSL_WORKTREE) {
  const worktree: Worktree = {
    worktreeId: 'repo-1::wt',
    repoId: 'repo-1',
    repo: 'app',
    branch: 'main',
    displayName: 'wt',
    path,
    hostId: 'local',
    terminalPlatform,
    liveTerminalCount: 0,
    hasAttachedPty: false,
    unread: false,
    isPinned: false,
    linkedPR: null
  }
  return resolveMobileAiVaultSessionResumeTarget({
    session: session(filePath),
    activeWorktreeId: worktree.worktreeId,
    worktrees: [worktree],
    catalog: {
      repos: [{ id: 'repo-1', path, executionHostId: 'local', connectionId: null }],
      folderWorkspaces: [],
      projectGroups: []
    },
    hostPlatform: 'win32'
  })
}

describe('resume from history in a WSL-share workspace on a Windows host', () => {
  it('resumes a WSL transcript once the host reports the workspace as linux', () => {
    const target = resolve(WSL_TRANSCRIPT, 'linux')
    expect(target.status).toBe('ready')
    expect(target.status === 'ready' ? target.terminalPlatform : null).toBe('linux')
  })

  // Hosts before the fix sent win32 for these workspaces, which reads as the native namespace.
  it('refuses when the host reports the WSL-share workspace as win32', () => {
    expect(resolve(WSL_TRANSCRIPT, 'win32').status).toBe('blocked')
  })

  it('still refuses a Windows-native transcript in the WSL workspace', () => {
    expect(resolve(WINDOWS_TRANSCRIPT, 'linux').status).toBe('blocked')
  })

  it('still refuses a transcript from another distro', () => {
    const debian = '\\\\wsl.localhost\\Debian\\home\\ada\\.claude\\projects\\app\\s.jsonl'
    expect(resolve(debian, 'linux').status).toBe('blocked')
  })

  it('still refuses a WSL transcript in a Windows-drive workspace', () => {
    expect(resolve(WSL_TRANSCRIPT, 'win32', 'C:\\Users\\ada\\app').status).toBe('blocked')
  })
})
