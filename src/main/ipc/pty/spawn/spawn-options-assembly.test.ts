import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as gitBash from '../../../pty/shell-startup/git-bash'
import { assemblePtySpawnLaunchOptions } from './spawn-options-assembly'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/workspace/identity/floating-workspace-id'
import { setAgentFullAccessPolicy } from '../../../../shared/agent-launch/permissions/agent-full-access-policy'
import { getDefaultPersistedState } from '#shared/orca-profiles/constants'

const assemble = (overrides: Partial<Parameters<typeof assemblePtySpawnLaunchOptions>[0]> = {}) =>
  assemblePtySpawnLaunchOptions({
    args: { cols: 80, rows: 24, launchAgent: 'claude' },
    env: {},
    envToDelete: [],
    launchCommand: 'claude --dangerously-skip-permissions',
    cwd: undefined,
    isDaemonHostSpawn: true,
    preAdoptedStablePane: false,
    isNewSession: true,
    codexRuntime: 'host',
    expectedWslDistro: null,
    requestedAgentTeamsPath: undefined,
    selectedCodexHomePath: null,
    shellOverride: undefined,
    paneKey: null,
    sessionId: undefined,
    spawnIntent: undefined,
    store: undefined,
    claudeAuth: null,
    ...overrides
  })

const originalPlatform = process.platform

function stubPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
}

function stubProcessUid(uid: number): void {
  if (typeof process.getuid === 'function') {
    vi.spyOn(process, 'getuid').mockReturnValue(uid)
  }
}

beforeEach(() => {
  // A root CI container may export these; the gate must be tested apart from the runner's env.
  vi.stubEnv('IS_SANDBOX', '')
  vi.stubEnv('CLAUDE_CODE_BUBBLEWRAP', '')
})

afterEach(() => {
  stubPlatform(originalPlatform)
  setAgentFullAccessPolicy(() => false)
  gitBash.setGitBashAvailabilityCacheForTests(null)
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

it.each([
  [FLOATING_TERMINAL_WORKTREE_ID, true, false],
  ['repo::/worktree', true, true],
  ['folder:/workspace', true, true],
  ['repo::/worktree', false, false]
])(
  'isolates shell history for %s with the setting %s: %s',
  async (worktreeId, setting, expected) => {
    const { spawnOptions } = await assemble({
      args: { cols: 80, rows: 24, worktreeId },
      launchCommand: undefined,
      historyIsolationEnabled: setting
    })
    expect(spawnOptions.historyIsolationEnabled).toBe(expected)
  }
)

describe('a team that blocks full access', () => {
  it('starts no agent with it, even when the rule arrives while the launch is prepared', async () => {
    let blocked = false
    setAgentFullAccessPolicy(() => blocked)
    const launch = assemble()
    const goose = assemble({
      args: { cols: 80, rows: 24, launchAgent: 'goose' },
      launchCommand: 'goose',
      env: { GOOSE_MODE: 'auto', KEEP: '1' }
    })
    blocked = true
    expect((await launch).spawnOptions.command).toBe('claude')
    const { env, spawnOptions } = await goose
    expect(env).toMatchObject({ KEEP: '1' })
    expect(env).not.toHaveProperty('GOOSE_MODE')
    expect(spawnOptions.env).toBe(env)
  })

  it.each([
    ['auto', true],
    ['approve', false]
  ])('drops an inherited GOOSE_MODE=%s: %s', async (mode, dropped) => {
    vi.stubEnv('GOOSE_MODE', mode)
    setAgentFullAccessPolicy(() => true)
    const { spawnOptions } = await assemble({
      args: { cols: 80, rows: 24, launchAgent: 'goose' },
      launchCommand: 'goose'
    })
    expect(spawnOptions.envToDelete?.includes('GOOSE_MODE')).toBe(dropped)
  })
})

describe('host canonical realpath scoped permission reconciliation on spawn', () => {
  let sandbox: string

  beforeEach(async () => {
    // Control UID deterministically so explicit-choice assertions pass on root and non-root runners.
    stubProcessUid(1000)
    sandbox = await realpath(await mkdtemp(join(tmpdir(), 'orca-spawn-perm-')))
  })

  afterEach(async () => {
    await rm(sandbox, { recursive: true, force: true })
  })

  it('rewrites inherited renderer full-access commands when the actual spawn folder has an ask rule', async () => {
    const restrictedDir = join(sandbox, 'restricted')
    await mkdir(restrictedDir, { recursive: true })
    const settings = {
      ...getDefaultPersistedState(sandbox).settings,
      agentPermissionDefault: 'full-access' as const,
      agentPermissionOverrides: {},
      agentPermissionFolders: {
        [restrictedDir]: { default: 'ask' as const }
      }
    }

    const { spawnOptions } = await assemble({
      cwd: restrictedDir,
      launchCommand: "claude '--dangerously-skip-permissions' --prefill 'Investigate'",
      getSettings: () => settings
    })
    expect(spawnOptions.command).not.toContain('--dangerously-skip-permissions')
    expect(spawnOptions.command).toMatch(/--permission-mode['"]?\s+['"]?default/)
    expect(spawnOptions.command).toContain("--prefill 'Investigate'")

    // Explicit per-launch permission pick retains highest precedence.
    const explicit = await assemble({
      cwd: restrictedDir,
      launchCommand: "claude '--dangerously-skip-permissions' --prefill 'Investigate'",
      launchSessionOptions: { permissionMode: 'full-access' },
      getSettings: () => settings
    })
    expect(explicit.spawnOptions.command).toContain('--dangerously-skip-permissions')
  })

  it.skipIf(process.platform === 'win32')(
    'resolves symlinked folder launches to canonical realpath before enforcing folder permissions',
    async () => {
      const realRestricted = join(sandbox, 'real-restricted')
      const symlinkToRestricted = join(sandbox, 'link-to-restricted')
      const trustedDir = join(sandbox, 'trusted')
      const outsideDir = join(sandbox, 'outside')
      const symlinkToOutside = join(trustedDir, 'link-to-outside')
      await mkdir(realRestricted, { recursive: true })
      await mkdir(trustedDir, { recursive: true })
      await mkdir(outsideDir, { recursive: true })
      await symlink(realRestricted, symlinkToRestricted)
      await symlink(outsideDir, symlinkToOutside)

      // Symlink pointing into a restricted folder inherits the real folder's ask rule over global full-access.
      const restrictedSettings = {
        ...getDefaultPersistedState(sandbox).settings,
        agentPermissionDefault: 'full-access' as const,
        agentPermissionOverrides: {},
        agentPermissionFolders: {
          [realRestricted]: { default: 'ask' as const }
        }
      }
      const symlinkFolder = await assemble({
        cwd: symlinkToRestricted,
        launchCommand: "claude '--dangerously-skip-permissions' --prefill 'Hello'",
        getSettings: () => restrictedSettings
      })
      expect(symlinkFolder.spawnOptions.command).not.toContain('--dangerously-skip-permissions')
      expect(symlinkFolder.spawnOptions.command).toMatch(/--permission-mode['"]?\s+['"]?default/)

      // Explicit per-launch choice still beats the canonical symlink folder rule.
      const explicitOnSymlink = await assemble({
        cwd: symlinkToRestricted,
        launchCommand: "claude '--dangerously-skip-permissions' --prefill 'Hello'",
        launchSessionOptions: { permissionMode: 'full-access' },
        getSettings: () => restrictedSettings
      })
      expect(explicitOnSymlink.spawnOptions.command).toContain('--dangerously-skip-permissions')

      // Goose env-based full-access is also cleared on symlinked restricted folder.
      const gooseOnSymlink = await assemble({
        args: { cols: 80, rows: 24, launchAgent: 'goose' },
        cwd: symlinkToRestricted,
        launchCommand: 'goose',
        env: { GOOSE_MODE: 'auto', KEEP: '1' },
        getSettings: () => restrictedSettings
      })
      expect(gooseOnSymlink.env).toMatchObject({ KEEP: '1' })
      expect(gooseOnSymlink.env).not.toHaveProperty('GOOSE_MODE')

      // Symlink inside a trusted folder pointing outside must NOT retain full-access.
      const trustedSettings = {
        ...getDefaultPersistedState(sandbox).settings,
        agentPermissionDefault: 'ask' as const,
        agentPermissionOverrides: {},
        agentPermissionFolders: {
          [trustedDir]: { default: 'full-access' as const }
        }
      }
      const escapeLaunch = await assemble({
        cwd: symlinkToOutside,
        launchCommand: "claude '--dangerously-skip-permissions'",
        getSettings: () => trustedSettings
      })
      expect(escapeLaunch.spawnOptions.command).not.toContain('--dangerously-skip-permissions')
      expect(escapeLaunch.spawnOptions.command).toMatch(/--permission-mode['"]?\s+['"]?default/)
    }
  )

  it.skipIf(process.platform === 'win32')(
    'applies scoped permissions before Claude root fallback so root hosts never regain --dangerously-skip-permissions',
    async () => {
      stubProcessUid(0)
      const workspaceDir = join(sandbox, 'root-workspace')
      const restrictedDir = join(sandbox, 'root-restricted')
      await mkdir(workspaceDir, { recursive: true })
      await mkdir(restrictedDir, { recursive: true })

      const settings = {
        ...getDefaultPersistedState(sandbox).settings,
        agentPermissionDefault: 'full-access' as const,
        agentPermissionOverrides: {},
        agentPermissionFolders: {
          [restrictedDir]: { default: 'ask' as const }
        }
      }

      // Inherited full-access with an unrelated folder rule on an unsandboxed root host must drop
      // the bypass flag and preserve the Claude root fallback notice.
      const rootFullAccess = await assemble({
        cwd: workspaceDir,
        launchCommand: "claude '--dangerously-skip-permissions' --prefill 'Hello'",
        getSettings: () => settings
      })
      expect(rootFullAccess.spawnOptions.command).not.toContain('--dangerously-skip-permissions')
      expect(rootFullAccess.spawnOptions.startupNotice).toContain('root')

      // When a matching folder rule resolves to ask, root fallback is not needed and ask wins.
      const rootRestricted = await assemble({
        cwd: restrictedDir,
        launchCommand: "claude '--dangerously-skip-permissions' --prefill 'Hello'",
        getSettings: () => settings
      })
      expect(rootRestricted.spawnOptions.command).not.toContain('--dangerously-skip-permissions')
      expect(rootRestricted.spawnOptions.command).toMatch(/--permission-mode['"]?\s+['"]?default/)
      expect(rootRestricted.spawnOptions.startupNotice).toBeUndefined()
    }
  )

  it('preserves explicit per-launch authored agentArgs permission flags while still reconciling inherited recipes', async () => {
    const trustedDir = join(sandbox, 'trusted-authored')
    const restrictedDir = join(sandbox, 'restricted-authored')
    await mkdir(trustedDir, { recursive: true })
    await mkdir(restrictedDir, { recursive: true })

    const trustedSettings = {
      ...getDefaultPersistedState(sandbox).settings,
      agentPermissionDefault: 'ask' as const,
      agentPermissionOverrides: {},
      agentPermissionFolders: {
        [trustedDir]: { default: 'full-access' as const }
      }
    }
    const authoredDefault = await assemble({
      cwd: trustedDir,
      launchCommand: "claude '--permission-mode' 'default'",
      authoredAgentArgs: '--permission-mode default',
      getSettings: () => trustedSettings
    })
    expect(authoredDefault.spawnOptions.command).not.toContain('--dangerously-skip-permissions')
    expect(authoredDefault.spawnOptions.command).toMatch(/--permission-mode['"]?\s+['"]?default/)

    const restrictedSettings = {
      ...getDefaultPersistedState(sandbox).settings,
      agentPermissionDefault: 'full-access' as const,
      agentPermissionOverrides: {},
      agentPermissionFolders: {
        [restrictedDir]: { default: 'ask' as const }
      }
    }
    const authoredBypass = await assemble({
      cwd: restrictedDir,
      launchCommand: "claude '--dangerously-skip-permissions'",
      authoredAgentArgs: '--dangerously-skip-permissions',
      getSettings: () => restrictedSettings
    })
    expect(authoredBypass.spawnOptions.command).toContain('--dangerously-skip-permissions')

    // Per-launch args without permission flags do not exempt inherited recipes from reconciliation.
    const modelOnlyAuthored = await assemble({
      cwd: restrictedDir,
      launchCommand: "claude '--dangerously-skip-permissions' --model sonnet",
      authoredAgentArgs: '--model sonnet',
      getSettings: () => restrictedSettings
    })
    expect(modelOnlyAuthored.spawnOptions.command).not.toContain('--dangerously-skip-permissions')
    expect(modelOnlyAuthored.spawnOptions.command).toMatch(/--permission-mode['"]?\s+['"]?default/)
  })

  it('preserves agentCmdOverrides permission flags when resolved choice is own while stripping renderer-inherited typed flags', async () => {
    const workspaceDir = join(sandbox, 'cmd-override-workspace')
    const otherDir = join(sandbox, 'cmd-override-other')
    await mkdir(workspaceDir, { recursive: true })
    await mkdir(otherDir, { recursive: true })

    // Unrelated folder rule + global default `own` must preserve permission flags in agentCmdOverrides.
    const ownAcceptEditsSettings = {
      ...getDefaultPersistedState(sandbox).settings,
      agentPermissionDefault: 'own' as const,
      agentPermissionOverrides: {},
      agentCmdOverrides: { claude: 'claude --permission-mode acceptEdits' },
      agentPermissionFolders: {
        [otherDir]: { default: 'ask' as const }
      }
    }
    const ownAcceptEdits = await assemble({
      cwd: workspaceDir,
      launchCommand: "claude --permission-mode acceptEdits --prefill 'Hi'",
      getSettings: () => ownAcceptEditsSettings
    })
    expect(ownAcceptEdits.spawnOptions.command).toBe(
      "claude --permission-mode acceptEdits --prefill 'Hi'"
    )

    // Even a bypass flag authored inside agentCmdOverrides is preserved when resolved choice is own.
    const ownBypassSettings = {
      ...ownAcceptEditsSettings,
      agentCmdOverrides: { claude: 'claude --dangerously-skip-permissions' }
    }
    const ownBypass = await assemble({
      cwd: workspaceDir,
      launchCommand: "claude --dangerously-skip-permissions --prefill 'Hi'",
      getSettings: () => ownBypassSettings
    })
    expect(ownBypass.spawnOptions.command).toBe(
      "claude --dangerously-skip-permissions --prefill 'Hi'"
    )

    // Renderer-inherited typed flag appended after agentCmdOverrides IS stripped when a folder rule resolves to own.
    const folderOwnSettings = {
      ...getDefaultPersistedState(sandbox).settings,
      agentPermissionDefault: 'full-access' as const,
      agentPermissionOverrides: {},
      agentCmdOverrides: { claude: 'claude --permission-mode acceptEdits' },
      agentPermissionFolders: {
        [workspaceDir]: { default: 'own' as const }
      }
    }
    const strippedInherited = await assemble({
      cwd: workspaceDir,
      launchCommand:
        "claude --permission-mode acceptEdits '--dangerously-skip-permissions' --prefill 'Hi'",
      getSettings: () => folderOwnSettings
    })
    expect(strippedInherited.spawnOptions.command).not.toContain('--dangerously-skip-permissions')
    expect(strippedInherited.spawnOptions.command).toContain('--permission-mode acceptEdits')
    expect(strippedInherited.spawnOptions.command).toContain("--prefill 'Hi'")
  })

  it('inserts claude-agent-teams permission flags after the claude-teams subcommand', async () => {
    const restrictedDir = join(sandbox, 'teams-restricted')
    const trustedDir = join(sandbox, 'teams-trusted')
    await mkdir(restrictedDir, { recursive: true })
    await mkdir(trustedDir, { recursive: true })

    const settings = {
      ...getDefaultPersistedState(sandbox).settings,
      agentPermissionDefault: 'full-access' as const,
      agentPermissionOverrides: {},
      agentPermissionFolders: {
        [restrictedDir]: { default: 'ask' as const },
        [trustedDir]: { default: 'full-access' as const }
      }
    }

    const askTeams = await assemble({
      args: { cols: 80, rows: 24, launchAgent: 'claude-agent-teams' },
      cwd: restrictedDir,
      launchCommand: "orca claude-teams '--dangerously-skip-permissions' --prefill 'Hi'",
      getSettings: () => settings
    })
    expect(askTeams.spawnOptions.command).toMatch(
      /^orca claude-teams ['"]?--permission-mode['"]? ['"]?default['"]? --prefill 'Hi'$/
    )

    const fullAccessPathTeams = await assemble({
      args: { cols: 80, rows: 24, launchAgent: 'claude-agent-teams' },
      cwd: trustedDir,
      launchCommand:
        "/usr/local/bin/orca claude-teams '--permission-mode' 'default' --prefill 'Hi'",
      getSettings: () => settings
    })
    expect(fullAccessPathTeams.spawnOptions.command).toMatch(
      /^\/usr\/local\/bin\/orca claude-teams ['"]?--dangerously-skip-permissions['"]? --prefill 'Hi'$/
    )
  })

  it('preserves resolved permissions for wrapped command overrides and fails closed when restrictive enforcement is unsafe', async () => {
    const restrictedDir = join(sandbox, 'wrapped-restricted')
    const trustedDir = join(sandbox, 'wrapped-trusted')
    await mkdir(restrictedDir, { recursive: true })
    await mkdir(trustedDir, { recursive: true })

    const wrappedSettings = {
      ...getDefaultPersistedState(sandbox).settings,
      agentPermissionDefault: 'full-access' as const,
      agentPermissionOverrides: {},
      agentCmdOverrides: { claude: 'npx @anthropic-ai/claude-code' },
      agentPermissionFolders: {
        [restrictedDir]: { default: 'ask' as const },
        [trustedDir]: { default: 'full-access' as const }
      }
    }

    const wrappedAsk = await assemble({
      cwd: restrictedDir,
      launchCommand:
        "npx @anthropic-ai/claude-code '--dangerously-skip-permissions' --prefill 'Hi'",
      getSettings: () => wrappedSettings
    })
    expect(wrappedAsk.spawnOptions.command).not.toContain('--dangerously-skip-permissions')
    expect(wrappedAsk.spawnOptions.command).toMatch(
      /^npx @anthropic-ai\/claude-code ['"]?--permission-mode['"]? ['"]?default['"]? --prefill 'Hi'$/
    )

    const wrappedFullAccess = await assemble({
      cwd: trustedDir,
      launchCommand: "npx @anthropic-ai/claude-code '--permission-mode' 'default' --prefill 'Hi'",
      getSettings: () => wrappedSettings
    })
    expect(wrappedFullAccess.spawnOptions.command).toMatch(
      /^npx @anthropic-ai\/claude-code ['"]?--dangerously-skip-permissions['"]? --prefill 'Hi'$/
    )

    // Unrewritable/ambiguous shell wrapper under a restrictive ask rule must fail closed rather than drop ask.
    const unsafeWrapperSettings = {
      ...wrappedSettings,
      agentCmdOverrides: { claude: "sh -c 'claude'" }
    }
    await expect(
      assemble({
        cwd: restrictedDir,
        launchCommand: "sh -c 'claude'",
        getSettings: () => unsafeWrapperSettings
      })
    ).rejects.toThrow(/cannot safely apply folder permission/i)
  })
})
