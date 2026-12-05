import { describe, expect, it, vi } from 'vitest'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import type { AiVaultResumePlatformState } from './ai-vault-resume-platform'
import { buildAiVaultResumeStartupForWorktree } from './ai-vault-resume-command'

vi.mock('@/lib/workspace/creation/new-workspace', () => ({ CLIENT_PLATFORM: 'win32' }))

const WORKSPACE = folderWorkspaceKey('scratch')
const TRANSCRIPT =
  '\\\\wsl.localhost\\Ubuntu\\home\\me\\.omp\\agent\\sessions\\-repo\\2026-12-04_01a2.jsonl'

function stateWithShell(terminalWindowsShell: string): AiVaultResumePlatformState {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a folder workspace reads only these fields.
  return {
    activeRepoId: null,
    activeWorktreeId: WORKSPACE,
    folderWorkspaces: [
      {
        id: 'scratch',
        projectGroupId: 'group',
        name: 'scratch',
        folderPath: 'C:\\Users\\me\\scratch',
        linkedTask: null,
        comment: '',
        isArchived: false,
        isUnread: false
      }
    ],
    projects: [],
    repos: [],
    worktreesByRepo: {},
    settings: { terminalWindowsShell }
  } as unknown as AiVaultResumePlatformState
}

function resumeCommand(terminalWindowsShell: string): string {
  return buildAiVaultResumeStartupForWorktree({
    state: stateWithShell(terminalWindowsShell),
    worktreeId: WORKSPACE,
    session: {
      agent: 'omp',
      sessionId: '01a2',
      cwd: '/home/me/repo',
      codexHome: null,
      filePath: TRANSCRIPT
    }
  }).command
}

describe('resuming from a Windows folder workspace', () => {
  it('passes the Linux transcript path when its tabs open WSL', () => {
    const command = resumeCommand('wsl.exe')
    expect(command).toContain('/home/me/.omp/agent/sessions/-repo/2026-12-04_01a2.jsonl')
    expect(command).not.toContain('wsl.localhost')
  })

  it('keeps the UNC path when its tabs open PowerShell', () => {
    expect(resumeCommand('powershell.exe')).toContain('wsl.localhost')
  })
})
