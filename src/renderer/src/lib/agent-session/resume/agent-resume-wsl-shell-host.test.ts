import { describe, expect, it, vi } from 'vitest'
import { buildAgentResumeStartupPlan } from '../../../../../shared/agent-launch/startup/tui-agent-resume-startup'
import { resolveAgentResumeLaunchTarget } from './agent-resume-launch-target'
import type { ProjectExecutionRuntimeResolution } from '../../../../../shared/execution-host/project-execution-runtime'

const WINDOWS_HOST: ProjectExecutionRuntimeResolution = {
  status: 'resolved',
  runtime: {
    kind: 'windows-host',
    hostPlatform: 'win32',
    projectId: 'p',
    reason: 'project-override',
    cacheKey: 'p'
  }
}

vi.mock('@/lib/workspace/creation/new-workspace', () => ({ CLIENT_PLATFORM: 'win32' }))
vi.mock('@/runtime/hosts/capabilities/local-git-bash-availability', () => ({
  readLocalGitBashAvailability: () => true
}))

function resumeInLocalPane(
  shell: { tab?: string; setting?: string },
  runtime?: 'windows-host',
  cwd = '/home/me/repo'
) {
  const target = resolveAgentResumeLaunchTarget({
    projectRuntime: runtime ? WINDOWS_HOST : undefined,
    connectionId: null,
    executionHostId: 'local',
    worktreePath: 'C:\\repo',
    terminalWindowsShell: shell.setting,
    tabShellOverride: shell.tab
  })
  return buildAgentResumeStartupPlan({
    agent: 'claude',
    providerSession: { key: 'session_id', id: 's-1', cwd },
    cmdOverrides: {},
    platform: target.platform,
    agentHostPlatform: target.agentHostPlatform,
    shell: target.shell,
    launchCwd: 'C:\\repo'
  })
}

describe('resuming a WSL chat in a local Windows pane without a project runtime', () => {
  it('resumes it when the pane itself runs WSL', () => {
    for (const shell of [{ tab: 'wsl.exe' }, { setting: 'wsl.exe' }]) {
      expect(resumeInLocalPane(shell)!.launchCommand).toMatch(/^cd '\/home\/me\/repo' && /)
    }
    const mntC = resumeInLocalPane({ setting: 'wsl.exe' }, undefined, '/mnt/c/repo/app')
    expect(mntC!.launchCommand).toMatch(/^cd '\/mnt\/c\/repo\/app' && /)
  })

  it('resumes a Git Bash chat recorded in MSYS form', () => {
    expect(resumeInLocalPane({ setting: 'git-bash' }, undefined, '/c/repo/app')).not.toBeNull()
    for (const tab of ['bash.exe', 'bash', 'C:\\Program Files\\Git\\bin\\bash.exe']) {
      expect(resumeInLocalPane({ tab }, undefined, 'C:\\repo')).not.toBeNull()
    }
  })

  it('refuses it in a Windows shell, including a WSL setting a host runtime replaces', () => {
    expect(resumeInLocalPane({ setting: 'powershell.exe' })).toBeNull()
    expect(resumeInLocalPane({ setting: 'wsl.exe' }, 'windows-host')).toBeNull()
  })
})

describe('quoting a resume for the shell a host runtime actually spawns', () => {
  function shellFor(shell: { tab?: string; setting?: string }) {
    return resolveAgentResumeLaunchTarget({
      projectRuntime: WINDOWS_HOST,
      connectionId: null,
      executionHostId: 'local',
      worktreePath: 'C:\\repo',
      terminalWindowsShell: shell.setting,
      tabShellOverride: shell.tab
    }).shell
  }

  it('quotes for cmd.exe when a WSL shell choice is swapped for COMSPEC', () => {
    expect(shellFor({ setting: 'wsl.exe' })).toBe('cmd')
    expect(shellFor({ tab: 'wsl.exe', setting: 'powershell.exe' })).toBe('cmd')
  })

  it('keeps a host shell the tab or setting names', () => {
    expect(shellFor({ tab: 'powershell.exe', setting: 'wsl.exe' })).toBe('powershell')
    expect(shellFor({ tab: 'git-bash' })).toBe('posix')
  })
})
