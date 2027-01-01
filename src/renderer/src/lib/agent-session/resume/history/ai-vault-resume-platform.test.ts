import { describe, expect, it, vi } from 'vitest'
import { AiVaultChatForkSourceSchema } from '#shared/ai-vault/contracts/ai-vault-chat-fork-contract'
import { buildAiVaultCliForkStartupForWorktree } from './ai-vault-session-fork-startup'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { resolveAiVaultSessionLaunchTarget } from '@/lib/agent-session/resume/history/ai-vault-session-launch-target'
import type { AiVaultResumePlatformState } from './ai-vault-resume-platform'
import { buildAiVaultResumeStartupForWorktree } from './ai-vault-resume-command'

vi.mock('@/lib/workspace/creation/new-workspace', () => ({ CLIENT_PLATFORM: 'win32' }))

const WORKSPACE = folderWorkspaceKey('scratch')
const UBUNTU_TRANSCRIPT =
  '\\\\wsl.localhost\\Ubuntu\\home\\me\\.omp\\agent\\sessions\\-repo\\2026-12-04_01a2.jsonl'
const LEGACY_WSL_TRANSCRIPT =
  '\\\\wsl$\\Ubuntu\\home\\me\\.omp\\agent\\sessions\\-repo\\2026-12-04_01a2.jsonl'

function stateWithShell(
  terminalWindowsShell: string,
  options?: { terminalWindowsWslDistro?: string | null; multiRepo?: boolean }
): AiVaultResumePlatformState {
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
    projectGroups: [{ id: 'group', parentGroupId: null }],
    projects: [],
    repos: options?.multiRepo
      ? [
          { id: 'repo-a', path: 'C:\\Users\\me\\a', projectGroupId: 'group' },
          { id: 'repo-b', path: 'C:\\Users\\me\\b', projectGroupId: 'group' }
        ]
      : [],
    worktreesByRepo: {},
    settings: {
      terminalWindowsShell,
      terminalWindowsWslDistro: options?.terminalWindowsWslDistro ?? null
    }
  } as unknown as AiVaultResumePlatformState
}

function resumeCommand(terminalWindowsShell: string, filePath: string = UBUNTU_TRANSCRIPT): string {
  return buildAiVaultResumeStartupForWorktree({
    state: stateWithShell(terminalWindowsShell),
    worktreeId: WORKSPACE,
    session: {
      agent: 'omp',
      sessionId: '01a2',
      cwd: '/home/me/repo',
      codexHome: null,
      filePath
    }
  }).command
}

describe('resuming from a Windows folder workspace', () => {
  it('translates WSL UNC transcripts to Linux paths and admits launch when tabs open WSL', () => {
    const state = stateWithShell('wsl.exe')
    expect(
      resolveAiVaultSessionLaunchTarget({
        sessionFilePath: UBUNTU_TRANSCRIPT,
        activeWorktreeId: WORKSPACE,
        targetState: state
      })
    ).toEqual({ status: 'ready', worktreeId: WORKSPACE })
    expect(resumeCommand('wsl.exe', UBUNTU_TRANSCRIPT)).toBe(
      "omp --resume '/home/me/.omp/agent/sessions/-repo/2026-12-04_01a2.jsonl'"
    )
    expect(resumeCommand(' C:\\Windows\\System32\\WSL.EXE ', LEGACY_WSL_TRANSCRIPT)).toBe(
      "omp --resume '/home/me/.omp/agent/sessions/-repo/2026-12-04_01a2.jsonl'"
    )
  })

  it('keeps the UNC path and rejects WSL launch targets when tabs open PowerShell or Git Bash', () => {
    for (const shell of ['powershell.exe', 'git-bash']) {
      expect(resumeCommand(shell)).toContain('wsl.localhost')
      expect(
        resolveAiVaultSessionLaunchTarget({
          sessionFilePath: UBUNTU_TRANSCRIPT,
          activeWorktreeId: WORKSPACE,
          targetState: stateWithShell(shell)
        }).status
      ).toBe('unsupported')
    }
  })
})

it('opens a native chat in the CLI with its copy or refuses before launching', () => {
  const session = AiVaultChatForkSourceSchema.parse({
    agent: 'claude',
    sourceAgent: 'claude',
    agentCopy: 'claude.gateway',
    sessionId: 'chat-a',
    filePath: 'history.jsonl',
    cwd: 'C:\\repo',
    codexHome: null,
    executionHostPlatform: 'win32'
  })
  const copy = {
    agent: 'claude' as const,
    id: 'claude.gateway',
    name: 'Gateway',
    command: 'gateway',
    args: '--verbose',
    env: { CLAUDE_CONFIG_DIR: 'copy-home' }
  }
  const launch = (agentCopies: (typeof copy & { disabled?: true })[]) =>
    buildAiVaultCliForkStartupForWorktree({
      state: stateWithShell('cmd.exe'),
      worktreeId: WORKSPACE,
      session,
      copied: false,
      owner: null,
      settings: { agentCopies }
    })
  const result = launch([copy])
  expect(result?.command).toMatch(/gateway.*--verbose.*--resume.*chat-a.*--fork-session/)
  expect(result?.env).toMatchObject({ CLAUDE_CONFIG_DIR: 'copy-home' })
  expect(result?.launchConfig?.agentCopy).toBe('claude.gateway')
  expect(() => launch([])).toThrow('Unknown agent copy')
  expect(() => launch([{ ...copy, disabled: true }])).toThrow('turned off')
})
