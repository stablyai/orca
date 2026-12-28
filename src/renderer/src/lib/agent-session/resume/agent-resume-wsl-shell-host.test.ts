import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SleepingAgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-resume'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { RuntimeStatus } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { SshConnectionState } from '#shared/remote-runtime/ssh/ssh-types'
import type { Repo } from '#shared/repository/repo-types'
import { buildAgentResumeStartupPlan } from '../../../../../shared/agent-launch/startup/tui-agent-resume-startup'
import { useAppStore } from '@/store/index'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { resolveAgentResumeLaunchTarget } from './agent-resume-launch-target'
import { launchSleepingAgentSession } from './sleeping-agent-session-launch'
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
})

describe('sleeping-agent resume scopes repo and worktree lookup to the target host', () => {
  const initialStoreState = useAppStore.getState()

  afterEach(() => {
    useAppStore.setState(initialStoreState, true)
  })

  const makeRepo = (overrides: Partial<Repo> & Pick<Repo, 'id' | 'path'>): Repo => ({
    displayName: 'app',
    badgeColor: '#000',
    addedAt: 1,
    ...overrides
  })

  const makeRuntimeStatus = (overrides: Partial<RuntimeStatus>): RuntimeStatus => ({
    runtimeId: 'rt-1',
    rendererGraphEpoch: 1,
    graphStatus: 'ready',
    authoritativeWindowId: 1,
    liveTabCount: 0,
    liveLeafCount: 0,
    ...overrides
  })

  const makeSshState = (
    targetId: string,
    remotePlatform: SshConnectionState['remotePlatform']
  ): SshConnectionState => ({
    targetId,
    status: 'connected',
    error: null,
    reconnectAttempt: 0,
    remotePlatform
  })

  function launchCommand(worktreeId: string, cwd: string): { ok: boolean; command?: string } {
    const record: SleepingAgentSessionRecord = {
      paneKey: 'tab-1:11111111-1111-4111-8111-111111111111',
      tabId: 'tab-1',
      worktreeId,
      agent: 'claude',
      providerSession: { key: 'session_id', id: 'sess-123', cwd },
      prompt: 'continue',
      state: 'working',
      origin: 'quit',
      capturedAt: 1_000,
      updatedAt: 1_000
    }
    let tabId = ''
    const ok = launchSleepingAgentSession(record, {
      suppressNavigation: true,
      onSessionLaunched: (id) => {
        tabId = id
      }
    })
    return {
      ok,
      command: tabId ? useAppStore.getState().pendingStartupByTabId[tabId]?.command : undefined
    }
  }

  it('quotes a local Windows worktree for its Windows shell when an SSH twin repo precedes it', () => {
    const sshRepo = makeRepo({
      id: 'repo-1',
      path: '/home/dev/app',
      connectionId: 'ssh-linux',
      executionHostId: 'ssh:ssh-linux'
    })
    const localRepo = makeRepo({
      id: 'repo-1',
      path: 'C:\\work\\app',
      executionHostId: 'local'
    })
    const localWorktree = makeWorktree({
      id: 'repo-1::C:\\work\\app-wt',
      repoId: 'repo-1',
      path: 'C:\\work\\app-wt',
      hostId: 'local'
    })
    useAppStore.setState({
      repos: [sshRepo, localRepo],
      worktreesByRepo: { 'repo-1': [localWorktree] },
      settings: { ...getDefaultSettings('C:\\work'), terminalWindowsShell: 'cmd.exe' }
    })

    expect(launchCommand(localWorktree.id, 'C:\\work\\app-wt\\packages\\web')).toEqual({
      ok: true,
      command: 'cd /d "C:\\work\\app-wt\\packages\\web" && claude "--resume" "sess-123"'
    })
    expect(launchCommand(localWorktree.id, '/home/dev/app')).toEqual({
      ok: false,
      command: undefined
    })
  })

  it('keeps a paired Windows server native worktree on PowerShell when a nested-SSH twin precedes it', () => {
    const nestedSshRepo = makeRepo({
      id: 'repo-1',
      path: '/home/dev/app',
      connectionId: 'nested-linux',
      executionHostId: 'runtime:win-box'
    })
    const nativeWinRepo = makeRepo({
      id: 'repo-1',
      path: 'C:\\work\\app',
      executionHostId: 'runtime:win-box'
    })
    const nativeWorktree = makeWorktree({
      id: 'repo-1::C:\\work\\app-wt',
      repoId: 'repo-1',
      path: 'C:\\work\\app-wt',
      hostId: 'runtime:win-box',
      runtimeOwnerEnvironmentId: 'win-box'
    })
    useAppStore.setState({
      repos: [nestedSshRepo, nativeWinRepo],
      worktreesByRepo: { 'repo-1': [nativeWorktree] },
      runtimeStatusByEnvironmentId: new Map([
        [
          'win-box',
          {
            checkedAt: 1_000,
            status: makeRuntimeStatus({
              hostPlatform: 'win32',
              terminalWindowsShell: 'powershell.exe'
            })
          }
        ]
      ])
    })

    expect(launchCommand(nativeWorktree.id, 'C:\\work\\app-wt\\packages\\web')).toEqual({
      ok: true,
      command:
        "Set-Location -LiteralPath 'C:\\work\\app-wt\\packages\\web'; claude '--resume' 'sess-123'"
    })
  })

  it('resolves launchCwd from the active host copy on twin worktrees and keeps legacy unstamped SSH rows', () => {
    const localRepo = makeRepo({ id: 'repo-1', path: 'C:\\work\\app', executionHostId: 'local' })
    const serverRepo = makeRepo({
      id: 'repo-1',
      path: '/srv/app',
      executionHostId: 'runtime:linux-srv'
    })
    const localTwin = makeWorktree({
      id: 'repo-1::shared-wt',
      repoId: 'repo-1',
      path: 'C:\\work\\app-wt',
      hostId: 'local'
    })
    const serverTwin = makeWorktree({
      id: 'repo-1::shared-wt',
      repoId: 'repo-1',
      path: '/srv/app-wt',
      hostId: 'runtime:linux-srv',
      runtimeOwnerEnvironmentId: 'linux-srv'
    })
    useAppStore.setState({
      repos: [localRepo, serverRepo],
      worktreesByRepo: { 'repo-1': [localTwin, serverTwin] },
      activeWorktreeId: 'repo-1::shared-wt',
      activeWorkspaceExecutionHostId: 'runtime:linux-srv',
      runtimeStatusByEnvironmentId: new Map([
        ['linux-srv', { checkedAt: 1_000, status: makeRuntimeStatus({ hostPlatform: 'linux' }) }]
      ])
    })

    expect(launchCommand('repo-1::shared-wt', '/srv/app-wt')).toEqual({
      ok: true,
      command: "claude '--resume' 'sess-123'"
    })

    const legacySshRepo = makeRepo({
      id: 'repo-legacy',
      path: '/home/dev/legacy',
      connectionId: 'ssh-linux'
    })
    const legacyWorktree = makeWorktree({
      id: 'repo-legacy::/home/dev/legacy-wt',
      repoId: 'repo-legacy',
      path: '/home/dev/legacy-wt'
    })
    useAppStore.setState({
      repos: [legacySshRepo],
      worktreesByRepo: { 'repo-legacy': [legacyWorktree] },
      activeWorktreeId: null,
      activeWorkspaceExecutionHostId: null,
      sshConnectionStates: new Map([['ssh-linux', makeSshState('ssh-linux', 'linux')]])
    })

    expect(launchCommand(legacyWorktree.id, '/home/dev/legacy-wt')).toEqual({
      ok: true,
      command: "claude '--resume' 'sess-123'"
    })
  })

  it('still changes to the recorded folder when conflicting rows leave the owner unresolved', () => {
    const id = 'repo-1::shared-wt'
    const rows = (['local', 'runtime:win-box'] as const).map((hostId) =>
      makeWorktree({ id, repoId: 'repo-1', path: 'C:\\work\\app-wt', hostId })
    )
    useAppStore.setState({
      repos: [
        makeRepo({ id: 'repo-1', path: 'C:\\work\\app', executionHostId: 'local' }),
        makeRepo({ id: 'repo-1', path: 'C:\\work\\app', executionHostId: 'runtime:win-box' })
      ],
      worktreesByRepo: { 'repo-1': rows },
      detectedWorktreesByRepo: {
        'repo-1': {
          repoId: 'repo-1',
          authoritative: true,
          source: 'git',
          worktrees: rows.map((row) => ({
            ...row,
            ownership: 'orca-managed',
            visible: true,
            selectedCheckout: false
          }))
        }
      },
      activeWorktreeId: null,
      activeWorkspaceExecutionHostId: null
    })

    expect(launchCommand(id, 'C:\\work\\app-wt\\packages\\web')).toEqual({
      ok: true,
      command:
        "Set-Location -LiteralPath 'C:\\work\\app-wt\\packages\\web'; claude '--resume' 'sess-123'"
    })
  })
})
