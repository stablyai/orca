import { describe, expect, it, vi } from 'vitest'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { resolveAiVaultSessionLaunchTarget } from '@/components/right-sidebar/ai-vault/session-actions/ai-vault-session-launch-target'
import type { AiVaultResumePlatformState } from './ai-vault-resume-platform'
import { buildAiVaultResumeStartupForWorktree } from './ai-vault-resume-command'

vi.mock('@/lib/workspace/creation/new-workspace', () => ({ CLIENT_PLATFORM: 'win32' }))

const WORKSPACE = folderWorkspaceKey('scratch')
const UBUNTU_TRANSCRIPT =
  '\\\\wsl.localhost\\Ubuntu\\home\\me\\.omp\\agent\\sessions\\-repo\\2026-12-04_01a2.jsonl'
const LEGACY_WSL_TRANSCRIPT =
  '\\\\wsl$\\Ubuntu\\home\\me\\.omp\\agent\\sessions\\-repo\\2026-12-04_01a2.jsonl'
const DEBIAN_TRANSCRIPT =
  '\\\\wsl.localhost\\Debian\\home\\me\\.omp\\agent\\sessions\\-repo\\2026-12-04_01a2.jsonl'
const WINDOWS_TRANSCRIPT = 'C:\\Users\\me\\.omp\\agent\\sessions\\-repo\\2026-12-04_01a2.jsonl'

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

  it('enforces the configured terminal WSL distro across standalone and multi-repo folders', () => {
    for (const multiRepo of [false, true]) {
      const state = stateWithShell('wsl.exe', {
        terminalWindowsWslDistro: 'Ubuntu',
        multiRepo
      })
      expect(
        resolveAiVaultSessionLaunchTarget({
          sessionFilePath: UBUNTU_TRANSCRIPT,
          activeWorktreeId: WORKSPACE,
          targetState: state
        }).status
      ).toBe('ready')
      expect(
        resolveAiVaultSessionLaunchTarget({
          sessionFilePath: DEBIAN_TRANSCRIPT,
          activeWorktreeId: WORKSPACE,
          targetState: state
        }).status
      ).toBe('unsupported')
      expect(
        resolveAiVaultSessionLaunchTarget({
          sessionFilePath: WINDOWS_TRANSCRIPT,
          activeWorktreeId: WORKSPACE,
          targetState: state
        }).status
      ).toBe('unsupported')
    }
  })

  it('keeps native Windows eligibility when a local-pinned folder resolves one local windows-host repo alongside an SSH repo', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a folder workspace reads only these fields.
    const state = {
      activeRepoId: null,
      activeWorktreeId: WORKSPACE,
      folderWorkspaces: [
        {
          id: 'scratch',
          projectGroupId: 'group',
          name: 'scratch',
          folderPath: 'C:\\Users\\me\\scratch',
          executionHostId: 'local',
          linkedTask: null,
          comment: '',
          isArchived: false,
          isUnread: false
        }
      ],
      projectGroups: [{ id: 'group', parentGroupId: null }],
      projects: [
        {
          id: 'proj-local',
          sourceRepoIds: ['repo-local'],
          localWindowsRuntimePreference: { kind: 'windows-host' }
        }
      ],
      repos: [
        { id: 'repo-local', path: 'C:\\Users\\me\\local', projectGroupId: 'group' },
        {
          id: 'repo-ssh',
          path: '/srv/remote',
          projectGroupId: 'group',
          executionHostId: 'ssh:remote'
        }
      ],
      worktreesByRepo: {},
      settings: {
        terminalWindowsShell: 'wsl.exe',
        terminalWindowsWslDistro: 'Ubuntu'
      }
    } as unknown as AiVaultResumePlatformState

    expect(
      resolveAiVaultSessionLaunchTarget({
        sessionFilePath: WINDOWS_TRANSCRIPT,
        activeWorktreeId: WORKSPACE,
        targetState: state
      }).status
    ).toBe('ready')
    expect(
      resolveAiVaultSessionLaunchTarget({
        sessionFilePath: UBUNTU_TRANSCRIPT,
        activeWorktreeId: WORKSPACE,
        targetState: state
      }).status
    ).toBe('unsupported')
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
