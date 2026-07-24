import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildAgentResumeStartupPlan } from '../../../../../shared/agent-launch/startup/tui-agent-resume-startup'
import { resolveAgentResumeLaunchTarget } from './agent-resume-launch-target'
import {
  resolveLocalWindowsTerminalRuntimeOptions,
  resolveLocalWindowsTerminalShellOverrideForTab
} from '../../../../../shared/shell/launch/local-windows-terminal-runtime'
import { resolveWindowsShellStartupFamily } from '../../../../../shared/shell/launch/windows-terminal-shell'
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

vi.mock('@/runtime/hosts/capabilities/local-git-bash-availability', () => ({
  readLocalGitBashAvailability: () => true
}))

beforeEach(() => {
  vi.stubGlobal('navigator', { userAgent: 'Windows' })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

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

  it("quotes a saved wsl.exe tab for the setting's Windows shell, else PowerShell", () => {
    expect(shellFor({ tab: 'wsl.exe', setting: 'powershell.exe' })).toBe('powershell')
    expect(shellFor({ tab: 'wsl.exe', setting: 'git-bash' })).toBe('posix')
    expect(shellFor({ tab: 'wsl.exe', setting: 'cmd.exe' })).toBe('cmd')
    expect(shellFor({ tab: 'wsl.exe', setting: 'wsl.exe' })).toBe('powershell')
    expect(shellFor({ setting: 'wsl.exe' })).toBe('powershell')
  })

  it('keeps a host shell the tab or setting names', () => {
    expect(shellFor({ tab: 'powershell.exe', setting: 'wsl.exe' })).toBe('powershell')
    expect(shellFor({ tab: 'git-bash' })).toBe('posix')
  })
})

describe('a Windows-host resume quotes for the shell its pane spawns', () => {
  const settings = ['powershell.exe', 'cmd.exe', 'git-bash', 'wsl.exe']

  function resumeShell(tab: string | undefined, setting: string) {
    return resolveAgentResumeLaunchTarget({
      projectRuntime: WINDOWS_HOST,
      connectionId: null,
      executionHostId: 'local',
      worktreePath: 'C:\\repo',
      terminalWindowsShell: setting,
      tabShellOverride: tab
    }).shell
  }

  it('matches the spawn of a restored wsl.exe tab', () => {
    for (const setting of settings) {
      const spawned = resolveLocalWindowsTerminalRuntimeOptions({
        requestedShellOverride: 'wsl.exe',
        settings: { terminalWindowsShell: setting, terminalWindowsWslDistro: null },
        projectRuntime: WINDOWS_HOST
      }).shellOverride
      expect(spawned).not.toBe('wsl.exe')
      expect(resolveWindowsShellStartupFamily(spawned)).toBe(resumeShell('wsl.exe', setting))
    }
  })

  it('matches the shell a new resume tab is created with', () => {
    for (const setting of settings) {
      const created = resolveLocalWindowsTerminalShellOverrideForTab({
        explicitShellOverride: undefined,
        defaultWindowsShell: setting,
        isWslWorktree: false,
        projectRuntime: WINDOWS_HOST
      })
      expect(resolveWindowsShellStartupFamily(created)).toBe(resumeShell(undefined, setting))
    }
  })
})

describe('a bridge chat restored after Run on Windows, with its saved wsl.exe tab', () => {
  function resumeBridgeChat(providerSession: { cwd?: string; transcriptPath?: string }) {
    const target = resolveAgentResumeLaunchTarget({
      projectRuntime: WINDOWS_HOST,
      connectionId: null,
      executionHostId: 'local',
      worktreePath: 'C:\\repo',
      terminalWindowsShell: 'powershell.exe',
      tabShellOverride: 'wsl.exe'
    })
    return buildAgentResumeStartupPlan({
      agent: 'claude',
      providerSession: { key: 'session_id', id: 's-1', ...providerSession },
      cmdOverrides: {},
      platform: target.platform,
      agentHostPlatform: target.agentHostPlatform,
      shell: target.shell,
      launchCwd: 'C:\\repo'
    })
  }

  it('refuses it by its WSL transcript when no launch folder was recorded', () => {
    expect(
      resumeBridgeChat({ transcriptPath: '/home/me/.claude/projects/-mnt-c-repo/s-1.jsonl' })
    ).toBeNull()
    expect(
      resumeBridgeChat({
        transcriptPath: '\\\\wsl.localhost\\Ubuntu\\home\\me\\.claude\\projects\\s-1.jsonl'
      })
    ).toBeNull()
    expect(resumeBridgeChat({ cwd: '/mnt/c/repo' })).toBeNull()
  })

  it('still resumes a chat Windows recorded', () => {
    expect(
      resumeBridgeChat({ transcriptPath: 'C:\\Users\\me\\.claude\\projects\\C--repo\\s-1.jsonl' })
    ).not.toBeNull()
  })
})
