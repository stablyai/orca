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

function resumeInLocalPane(shell: { tab?: string; setting?: string }, runtime?: 'windows-host') {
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
    providerSession: { key: 'session_id', id: 's-1', cwd: '/home/me/repo' },
    cmdOverrides: {},
    platform: target.platform,
    agentHostPlatform: target.agentHostPlatform,
    shell: target.shell,
    launchCwd: 'C:\\repo'
  })
}

describe('resuming a WSL chat in a local Windows pane without a project runtime', () => {
  it('resumes it when the pane itself runs WSL', () => {
    for (const shell of [{ tab: 'wsl.exe' }, { setting: 'wsl.exe' }, { tab: 'bash.exe' }]) {
      expect(resumeInLocalPane(shell)!.launchCommand).toMatch(/^cd '\/home\/me\/repo' && /)
    }
  })

  it('refuses it in a Windows shell, including a WSL setting a host runtime replaces', () => {
    expect(resumeInLocalPane({ setting: 'powershell.exe' })).toBeNull()
    expect(resumeInLocalPane({ setting: 'wsl.exe' }, 'windows-host')).toBeNull()
  })
})
