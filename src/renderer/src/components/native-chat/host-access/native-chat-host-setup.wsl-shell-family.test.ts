// @vitest-environment happy-dom
// #57735: on a stable (unchanged) state, the sign-in command a plain local worktree renders must
// use the same shell family as the terminal `createTab` resolves for that worktree. The real setup
// hook, real store and real createTab run here; Windows/WSL are synthetic (user-agent + state).
import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { GlobalWindowsRuntimeDefault } from '../../../../../shared/execution-host/project-runtime-preference'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { createGlobalSettingsFixture } from '../../../../../shared/settings/global-settings-test-fixture'
import type * as WebRuntimeTerminalCreationModule from '@/runtime/hosted-terminals/creation/web-runtime-terminal-creation'
import type * as WslHostUserStartModule from '@/runtime/hosts/wsl/wsl-host-user-start'

const callStructuredAgentSession = vi.hoisted(() => vi.fn())
const gitBashAvailability = vi.hoisted(() => vi.fn((): boolean | undefined => undefined))
type CreateOnHost = (request: { command: string }, options?: unknown) => Promise<{ status: string }>
const createWebRuntimeSessionTerminalOnHost = vi.hoisted(() => vi.fn<CreateOnHost>())
const startStoppedWslHostForUserAct = vi.hoisted(() => vi.fn())

vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession
}))

vi.mock('@/runtime/hosts/capabilities/local-git-bash-availability', () => ({
  readLocalGitBashAvailability: gitBashAvailability
}))

vi.mock(
  '@/runtime/hosted-terminals/creation/web-runtime-terminal-creation',
  async (importOriginal) => ({
    ...(await importOriginal<typeof WebRuntimeTerminalCreationModule>()),
    createWebRuntimeSessionTerminalOnHost
  })
)

vi.mock('@/runtime/hosts/wsl/wsl-host-user-start', async (importOriginal) => ({
  ...(await importOriginal<typeof WslHostUserStartModule>()),
  startStoppedWslHostForUserAct
}))

vi.mock('@/store/index', async () => {
  const { createTestStore } = await import('@/store/testing/app-store-test-fixture')
  return { useAppStore: createTestStore() }
})

const { useAppStore: store } = await import('@/store/index')
const { useNativeChatHostSetup } = await import('./native-chat-host-setup')

const REPO = 'repo-1'
const WT = `${REPO}::/work/feature`
const WINDOWS_PATH = 'C:\\work\\feature'
const WSL_UNC_PATH = '\\\\wsl.localhost\\Ubuntu\\home\\synthetic\\feature'
const ENVIRONMENT_ID = 'env-1'

type RuntimeDefault = GlobalWindowsRuntimeDefault

type SeedOptions = {
  shell?: string
  worktreePath?: string
  runtimeDefault?: RuntimeDefault
  repoConnectionId?: string | null
  /** Drop the saved runtime default so legacy shell-based runtime derivation applies. */
  legacyRuntime?: boolean
}

function worktree(path = WINDOWS_PATH, repoId = REPO) {
  return {
    id: WT,
    repoId,
    path,
    head: 'abc',
    branch: 'refs/heads/feature',
    isBare: false,
    isMainWorktree: false,
    displayName: 'feature',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    linkedGitLabMR: null,
    linkedGitLabIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    hostId: 'local' as const
  }
}

function seedWorkspace(over: SeedOptions = {}): void {
  store.setState(store.getInitialState(), true)
  const repo: Repo = {
    id: REPO,
    path: 'C:\\work\\repo',
    displayName: 'repo',
    badgeColor: '#000',
    addedAt: 0,
    executionHostId: 'local',
    connectionId: over.repoConnectionId ?? null
  }
  const settings = createGlobalSettingsFixture({
    ...(over.shell ? { terminalWindowsShell: over.shell } : {}),
    ...(over.runtimeDefault ? { localWindowsRuntimeDefault: over.runtimeDefault } : {})
  })
  if (over.legacyRuntime) {
    // Legacy profiles saved no runtime default; deleting the fixture key keeps the resolver on its
    // migration path instead of the fixture's explicit windows-host default.
    Reflect.deleteProperty(settings, 'localWindowsRuntimeDefault')
  }
  store.setState({
    settings,
    activeWorktreeId: WT,
    repos: [repo],
    worktreesByRepo: {
      [REPO]: [worktree(over.worktreePath ?? WINDOWS_PATH)]
    }
  })
}

function seedFolderWorkspace(shell: string, folderPath: string): string {
  seedWorkspace({ shell })
  const key = folderWorkspaceKey('fw-1')
  const folder: FolderWorkspace = {
    id: 'fw-1',
    projectGroupId: 'pg-1',
    name: 'folder',
    folderPath,
    connectionId: null,
    executionHostId: 'local',
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    createdAt: 0,
    updatedAt: 0
  }
  store.setState({ activeWorktreeId: key, folderWorkspaces: [folder] })
  return key
}

function seedEnvironmentStatus(shell: string, hostPlatform: NodeJS.Platform = 'win32'): void {
  store.setState({
    runtimeStatusByEnvironmentId: new Map([
      [
        ENVIRONMENT_ID,
        {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the selector reads only the platform/shell fields a real RuntimeStatus carries.
          status: {
            runtimeId: ENVIRONMENT_ID,
            hostPlatform,
            terminalWindowsShell: shell,
            gitBashAvailable: true
          } as unknown as RuntimeStatus,
          checkedAt: 1
        }
      ]
    ])
  })
}

function pressRealSetupSignIn(
  worktreeId: string,
  target: RuntimeClientTarget = { kind: 'local' }
): void {
  const hook = renderHook(() =>
    useNativeChatHostSetup({
      agent: 'claude',
      sessionId: 'session-1',
      target,
      worktreeId,
      account: 'system',
      failure: undefined,
      startFailures: [],
      journalItems: [],
      onRechecked: () => {}
    })
  )
  const signIn = hook.result.current.signIn
  if (!signIn) {
    throw new Error('real setup produced no sign-in action')
  }
  signIn.signIn()
}

function createdTab(worktreeId = WT) {
  const tab = store.getState().tabsByWorktree[worktreeId]?.[0]
  if (!tab) {
    return undefined
  }
  return { tab, startup: store.getState().pendingStartupByTabId[tab.id] }
}

/** The shell family the rendered command is written for. */
function commandFamily(command: string | undefined): 'posix' | 'powershell' | 'cmd' | 'unknown' {
  if (!command) {
    return 'unknown'
  }
  if (command.startsWith('sh -c ')) {
    return 'posix'
  }
  if (command.startsWith('(if defined ')) {
    return 'cmd'
  }
  if (command.includes('$env:CLAUDE_CONFIG_DIR')) {
    return 'powershell'
  }
  return 'unknown'
}

/** The family of a resolved tab shell; undefined means the Windows default (PowerShell). */
function tabFamily(shellOverride: string | undefined): 'posix' | 'powershell' | 'cmd' {
  const name = shellOverride?.replaceAll('\\', '/').split('/').pop()?.toLowerCase()
  if (name === 'wsl.exe' || name === 'wsl' || name === 'git-bash' || name === 'bash.exe') {
    return 'posix'
  }
  if (name === 'cmd.exe' || name === 'cmd') {
    return 'cmd'
  }
  return 'powershell'
}

beforeEach(() => {
  Object.defineProperty(window.navigator, 'userAgent', {
    configurable: true,
    value:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Orca/1.4.281 Chrome/120 Safari/537.36'
  })
  callStructuredAgentSession.mockReset()
  callStructuredAgentSession.mockResolvedValue({ env: {} })
  gitBashAvailability.mockReset()
  gitBashAvailability.mockReturnValue(undefined)
  createWebRuntimeSessionTerminalOnHost.mockReset()
  createWebRuntimeSessionTerminalOnHost.mockResolvedValue({ status: 'created' })
  startStoppedWslHostForUserAct.mockReset()
  startStoppedWslHostForUserAct.mockResolvedValue(true)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('#57735 sign-in command family follows the created tab shell (stable state)', () => {
  it('WSL UNC worktree + PowerShell setting: renders POSIX into the wsl.exe tab', async () => {
    seedWorkspace({ shell: 'powershell.exe', worktreePath: WSL_UNC_PATH })

    pressRealSetupSignIn(WT)
    await waitFor(() => expect(createdTab()).toBeDefined())

    const created = createdTab()!
    expect(created.tab.shellOverride).toBe('wsl.exe')
    expect(commandFamily(created.startup?.command)).toBe('posix')
    expect(created.startup?.command).toMatch(/^sh -c /)
  })

  it('explicit WSL project runtime + PowerShell setting: renders POSIX into the wsl.exe tab', async () => {
    seedWorkspace({
      shell: 'powershell.exe',
      runtimeDefault: { kind: 'wsl', distro: 'Ubuntu' }
    })

    pressRealSetupSignIn(WT)
    await waitFor(() => expect(createdTab()).toBeDefined())

    const created = createdTab()!
    expect(created.tab.shellOverride).toBe('wsl.exe')
    expect(commandFamily(created.startup?.command)).toBe('posix')
  })

  it('wsl-named setting under a windows-host runtime: renders PowerShell into the powershell.exe tab', async () => {
    seedWorkspace({ shell: 'wsl.exe', runtimeDefault: { kind: 'windows-host' } })

    pressRealSetupSignIn(WT)
    await waitFor(() => expect(createdTab()).toBeDefined())

    const created = createdTab()!
    // The runtime owns the shell; the raw setting must not move the command family.
    expect(created.tab.shellOverride).toBe('powershell.exe')
    expect(commandFamily(created.startup?.command)).toBe('powershell')
    expect(created.startup?.command).toContain('$env:CLAUDE_CONFIG_DIR')
  })

  it('keeps the human-readable display command unchanged for the WSL UNC state', async () => {
    seedWorkspace({ shell: 'powershell.exe', worktreePath: WSL_UNC_PATH })

    const hook = renderHook(() =>
      useNativeChatHostSetup({
        agent: 'claude',
        sessionId: 'session-1',
        target: { kind: 'local' },
        worktreeId: WT,
        account: 'system',
        failure: undefined,
        startFailures: [],
        journalItems: [],
        onRechecked: () => {}
      })
    )
    // The label is shell-independent; only the executed command changes family.
    expect(hook.result.current.signIn?.loginCommand).toBe('claude auth login')
  })
})

describe('#57735 stable non-WSL states keep their command family', () => {
  const controls: { name: string; over: SeedOptions; shellOverride: string | undefined }[] = [
    {
      name: 'plain PowerShell',
      over: { shell: 'powershell.exe' },
      shellOverride: 'powershell.exe'
    },
    { name: 'cmd.exe', over: { shell: 'cmd.exe' }, shellOverride: 'cmd.exe' },
    {
      name: 'legacy wsl.exe setting without a saved runtime default',
      over: { shell: 'wsl.exe', legacyRuntime: true },
      shellOverride: 'wsl.exe'
    },
    { name: 'default PowerShell setting', over: {}, shellOverride: 'powershell.exe' }
  ]

  it.each(controls)('$name', async ({ over, shellOverride }) => {
    seedWorkspace(over)

    pressRealSetupSignIn(WT)
    await waitFor(() => expect(createdTab()).toBeDefined())

    const created = createdTab()!
    expect(created.tab.shellOverride).toBe(shellOverride)
    expect(commandFamily(created.startup?.command)).toBe(tabFamily(shellOverride))
  })

  it('Git Bash available keeps its POSIX command', async () => {
    seedWorkspace({ shell: 'git-bash' })
    gitBashAvailability.mockReturnValue(true)

    pressRealSetupSignIn(WT)
    await waitFor(() => expect(createdTab()).toBeDefined())

    const created = createdTab()!
    expect(created.tab.shellOverride).toBe('git-bash')
    expect(commandFamily(created.startup?.command)).toBe('posix')
  })

  it('Git Bash missing falls back to PowerShell for both command and tab', async () => {
    seedWorkspace({ shell: 'git-bash' })
    gitBashAvailability.mockReturnValue(false)

    pressRealSetupSignIn(WT)
    await waitFor(() => expect(createdTab()).toBeDefined())

    const created = createdTab()!
    expect(created.tab.shellOverride).toBe('powershell.exe')
    expect(commandFamily(created.startup?.command)).toBe('powershell')
  })
})

describe('#57735 out-of-scope routes keep their pre-fix behavior', () => {
  it('folder workspace: the command stays on the host setting (scoped out)', async () => {
    const folderKey = seedFolderWorkspace('powershell.exe', WSL_UNC_PATH)

    pressRealSetupSignIn(folderKey)
    await waitFor(() => expect(createdTab(folderKey)).toBeDefined())

    const created = createdTab(folderKey)!
    // The folder mismatch stays unresolved by design; this fix must not change its command.
    expect(created.tab.shellOverride).toBe('wsl.exe')
    expect(commandFamily(created.startup?.command)).toBe('powershell')
  })

  it('environment target: the host status shell still decides the command', async () => {
    seedWorkspace({ shell: 'powershell.exe' })
    seedEnvironmentStatus('powershell.exe')

    pressRealSetupSignIn(WT, { kind: 'environment', environmentId: ENVIRONMENT_ID })
    await waitFor(() => expect(createWebRuntimeSessionTerminalOnHost).toHaveBeenCalledTimes(1))

    const request = createWebRuntimeSessionTerminalOnHost.mock.calls[0]![0]
    expect(startStoppedWslHostForUserAct).toHaveBeenCalledWith(ENVIRONMENT_ID)
    expect(commandFamily(request.command)).toBe('powershell')
  })

  it('local target over a remote repo keeps its command and adds no local shell override', async () => {
    seedWorkspace({ shell: 'powershell.exe', repoConnectionId: 'conn-1' })

    pressRealSetupSignIn(WT)
    await waitFor(() => expect(createdTab()).toBeDefined())

    const created = createdTab()!
    expect(created.tab.shellOverride).toBeUndefined()
    expect(commandFamily(created.startup?.command)).toBe('powershell')
  })
})
