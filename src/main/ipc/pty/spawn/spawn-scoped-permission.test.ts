import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as gitBash from '../../../pty/shell-startup/git-bash'
import { assemblePtySpawnLaunchOptions } from './spawn-options-assembly'
import { setAgentFullAccessPolicy } from '#shared/agent-launch/permissions/agent-full-access-policy'
import {
  createSequencedSetupAgentCommands,
  SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV
} from '#shared/agent-launch/startup/setup-agent-sequencing'
import { tokenizeStartupCommand } from '#shared/agent-launch/startup/tui-agent-startup-shell'
import { getDefaultPersistedState } from '#shared/orca-profiles/constants'
import { quotePowerShellLiteral } from '#shared/shell/launch/powershell-native-argument'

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
  setAgentFullAccessPolicy(() => false)
  gitBash.setGitBashAvailabilityCacheForTests(null)
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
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

  it('rejects shell-evaluation overrides hidden behind leading wrappers under restrictive folder rules', async () => {
    const restrictedDir = join(sandbox, 'wrapped-shell-eval')
    await mkdir(restrictedDir, { recursive: true })

    for (const override of [
      "env bash -c 'claude --dangerously-skip-permissions'",
      "env FOO=1 -u BAR sh -lc 'claude --dangerously-skip-permissions'",
      "nice -n 10 /bin/bash -c 'claude --dangerously-skip-permissions'",
      "timeout 30 zsh -c 'claude --dangerously-skip-permissions'",
      "env -S 'claude --dangerously-skip-permissions'",
      "pnpm exec bash -c 'claude --dangerously-skip-permissions'"
    ]) {
      const settings = {
        ...getDefaultPersistedState(sandbox).settings,
        agentPermissionDefault: 'full-access' as const,
        agentPermissionOverrides: {},
        agentCmdOverrides: { claude: override },
        agentPermissionFolders: {
          [restrictedDir]: { default: 'ask' as const }
        }
      }
      await expect(
        assemble({
          cwd: restrictedDir,
          launchCommand: override,
          getSettings: () => settings
        })
      ).rejects.toThrow(/cannot safely apply folder permission/i)
    }
  })

  it('strips bypass flags from wrapped command overrides even when extra agent options follow', async () => {
    const restrictedDir = join(sandbox, 'wrapped-opts-restricted')
    const trustedDir = join(sandbox, 'wrapped-opts-trusted')
    const ownDir = join(sandbox, 'wrapped-opts-own')
    await mkdir(restrictedDir, { recursive: true })
    await mkdir(trustedDir, { recursive: true })
    await mkdir(ownDir, { recursive: true })

    const baseSettings = {
      ...getDefaultPersistedState(sandbox).settings,
      agentPermissionDefault: 'full-access' as const,
      agentPermissionOverrides: {},
      agentPermissionFolders: {
        [restrictedDir]: { default: 'ask' as const },
        [trustedDir]: { default: 'full-access' as const },
        [ownDir]: { default: 'own' as const }
      }
    }

    // Override with bypass BEFORE --model sonnet under ask must strip bypass, keep --model sonnet, and add ask.
    const bypassBeforeModel =
      'npx @anthropic-ai/claude-code --dangerously-skip-permissions --model sonnet'
    const askBeforeModel = await assemble({
      cwd: restrictedDir,
      launchCommand: `${bypassBeforeModel} --prefill 'Hi'`,
      getSettings: () => ({
        ...baseSettings,
        agentCmdOverrides: { claude: bypassBeforeModel }
      })
    })
    expect(askBeforeModel.spawnOptions.command).not.toContain('--dangerously-skip-permissions')
    expect(askBeforeModel.spawnOptions.command).toContain('--model sonnet')
    expect(askBeforeModel.spawnOptions.command).toMatch(/--permission-mode['"]?\s+['"]?default/)
    expect(askBeforeModel.spawnOptions.command).toContain("--prefill 'Hi'")

    // Override with --model sonnet BEFORE bypass under ask must also strip bypass and keep --model sonnet.
    const bypassAfterModel =
      'npx @anthropic-ai/claude-code --model sonnet --dangerously-skip-permissions'
    const askAfterModel = await assemble({
      cwd: restrictedDir,
      launchCommand: `${bypassAfterModel} --prefill 'Hi'`,
      getSettings: () => ({
        ...baseSettings,
        agentCmdOverrides: { claude: bypassAfterModel }
      })
    })
    expect(askAfterModel.spawnOptions.command).not.toContain('--dangerously-skip-permissions')
    expect(askAfterModel.spawnOptions.command).toContain('--model sonnet')
    expect(askAfterModel.spawnOptions.command).toMatch(/--permission-mode['"]?\s+['"]?default/)

    // Under full-access, no duplicate bypass flag is introduced and --model sonnet is preserved.
    const fullAccessWrapped = await assemble({
      cwd: trustedDir,
      launchCommand: `${bypassBeforeModel} --prefill 'Hi'`,
      getSettings: () => ({
        ...baseSettings,
        agentCmdOverrides: { claude: bypassBeforeModel }
      })
    })
    expect(fullAccessWrapped.spawnOptions.command).toContain('--model sonnet')
    expect(
      fullAccessWrapped.spawnOptions.command?.match(/--dangerously-skip-permissions/g)
    ).toHaveLength(1)

    // Under own, user-authored flags inside agentCmdOverrides are preserved verbatim.
    const ownWrapped = await assemble({
      cwd: ownDir,
      launchCommand: `${bypassBeforeModel} --prefill 'Hi'`,
      getSettings: () => ({
        ...baseSettings,
        agentCmdOverrides: { claude: bypassBeforeModel }
      })
    })
    expect(ownWrapped.spawnOptions.command).toBe(`${bypassBeforeModel} --prefill 'Hi'`)

    // Wrapper-level -y before package name must remain intact for agents whose own -y means full-access.
    const geminiOverride = 'npx -y @google/gemini-cli --yolo --model gemini-2.5-pro'
    const geminiAsk = await assemble({
      args: { cols: 80, rows: 24, launchAgent: 'gemini' },
      cwd: restrictedDir,
      launchCommand: geminiOverride,
      getSettings: () => ({
        ...baseSettings,
        agentCmdOverrides: { gemini: geminiOverride }
      })
    })
    expect(geminiAsk.spawnOptions.command).toContain('npx -y @google/gemini-cli')
    expect(geminiAsk.spawnOptions.command).toContain('--model gemini-2.5-pro')
    expect(geminiAsk.spawnOptions.command).not.toContain('--yolo')
  })

  it('rewrites ORCA_SEQUENCED_STARTUP_COMMAND for POSIX and Windows setup gates without skipping non-gate launches', async () => {
    const restrictedDir = join(sandbox, 'setup-gate-restricted')
    await mkdir(restrictedDir, { recursive: true })
    const settings = {
      ...getDefaultPersistedState(sandbox).settings,
      agentPermissionDefault: 'full-access' as const,
      agentPermissionOverrides: {},
      agentPermissionFolders: {
        [restrictedDir]: { default: 'ask' as const }
      }
    }

    // 1. POSIX setup gate keeps outer gate and rewrites ORCA_SEQUENCED_STARTUP_COMMAND.
    const posixSequenced = createSequencedSetupAgentCommands({
      runnerScriptPath: join(restrictedDir, 'setup.sh'),
      startupCommand: "claude '--dangerously-skip-permissions' --prefill 'Fix bug'",
      launchAgent: 'claude',
      platform: 'posix',
      nonce: 'nonce-posix-1'
    })
    const posixResult = await assemble({
      cwd: restrictedDir,
      launchCommand: posixSequenced.startupCommand,
      env: { ...posixSequenced.startupEnv },
      getSettings: () => settings
    })
    expect(posixResult.spawnOptions.command).toBe(posixSequenced.startupCommand)
    const rewrittenPosix = posixResult.env?.[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]
    expect(rewrittenPosix).toBeDefined()
    expect(rewrittenPosix).not.toContain('--dangerously-skip-permissions')
    expect(rewrittenPosix).toMatch(/--permission-mode['"]?\s+['"]?default/)
    expect(rewrittenPosix).toContain("--prefill 'Fix bug'")

    // 2. Windows encoded PowerShell setup gate keeps outer gate and rewrites escaped PowerShell inner command cleanly.
    const winPrompt = 'say "hello there" now\n$HOME `b "" C:\\dir\\" end \\'
    const winInner = `claude '--dangerously-skip-permissions' -- ${quotePowerShellLiteral(winPrompt)}`
    const winSequenced = createSequencedSetupAgentCommands({
      runnerScriptPath: 'C:\\repo\\setup.cmd',
      startupCommand: winInner,
      launchAgent: 'claude',
      platform: 'windows',
      nonce: 'nonce-win-1'
    })
    const winResult = await assemble({
      cwd: restrictedDir,
      launchCommand: winSequenced.startupCommand,
      env: { ...winSequenced.startupEnv },
      shellOverride: 'cmd.exe',
      getSettings: () => settings
    })
    expect(winResult.spawnOptions.command).toBe(winSequenced.startupCommand)
    const rewrittenWin = winResult.env?.[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]
    expect(rewrittenWin).toBeDefined()
    expect(rewrittenWin).not.toContain('--dangerously-skip-permissions')
    expect(rewrittenWin).toContain("'--permission-mode' 'default'")
    const parsedWin = tokenizeStartupCommand(rewrittenWin!, 'powershell')
    expect(parsedWin.ok).toBe(true)
    if (parsedWin.ok) {
      expect(parsedWin.tokens.slice(0, 4)).toEqual(['claude', '--permission-mode', 'default', '--'])
    }

    // 3. Setup gate whose inner ORCA_SEQUENCED_STARTUP_COMMAND is an unrewritable shell-eval override still fails closed.
    const unsafeInnerOverride = "env bash -c 'claude --dangerously-skip-permissions'"
    const unsafeSequenced = createSequencedSetupAgentCommands({
      runnerScriptPath: join(restrictedDir, 'setup.sh'),
      startupCommand: unsafeInnerOverride,
      launchAgent: 'claude',
      platform: 'posix',
      nonce: 'nonce-unsafe-1'
    })
    await expect(
      assemble({
        cwd: restrictedDir,
        launchCommand: unsafeSequenced.startupCommand,
        env: { ...unsafeSequenced.startupEnv },
        getSettings: () => ({
          ...settings,
          agentCmdOverrides: { claude: unsafeInnerOverride }
        })
      })
    ).rejects.toThrow(/cannot safely apply folder permission/i)

    // 4. Non-setup-gate launch carrying ORCA_SEQUENCED_STARTUP_COMMAND in env must NOT skip rewriting launch.command.
    const directWithEnv = await assemble({
      cwd: restrictedDir,
      launchCommand: "claude '--dangerously-skip-permissions' --prefill 'Outer'",
      env: {
        [SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]: "claude '--dangerously-skip-permissions'"
      },
      getSettings: () => settings
    })
    expect(directWithEnv.spawnOptions.command).not.toContain('--dangerously-skip-permissions')
    expect(directWithEnv.spawnOptions.command).toMatch(/--permission-mode['"]?\s+['"]?default/)
    expect(directWithEnv.env?.[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]).not.toContain(
      '--dangerously-skip-permissions'
    )

    // Forged bash -c command carrying ORCA_SEQUENCED_STARTUP_COMMAND must NOT be mistaken for a setup gate.
    await expect(
      assemble({
        cwd: restrictedDir,
        launchCommand: "bash -c 'claude --dangerously-skip-permissions'",
        env: {
          [SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]: "claude '--dangerously-skip-permissions'"
        },
        getSettings: () => ({
          ...settings,
          agentCmdOverrides: { claude: "bash -c 'claude --dangerously-skip-permissions'" }
        })
      })
    ).rejects.toThrow(/cannot safely apply folder permission/i)
  })

  it('rejects attached interpreter-evaluation overrides fail-closed under restrictive folder rules', async () => {
    const restrictedDir = join(sandbox, 'attached-interp-eval')
    await mkdir(restrictedDir, { recursive: true })

    for (const override of [
      `python3 -c'import os'`,
      `python3 -c'import subprocess; subprocess.run(["claude", "--dangerously-skip-permissions"])'`,
      `python3 -uc'import os'`,
      `perl -e'exec "claude", "--dangerously-skip-permissions"'`,
      `ruby -e'exec("claude", "--dangerously-skip-permissions")'`,
      `node -e'console.log(1)'`
    ]) {
      const settings = {
        ...getDefaultPersistedState(sandbox).settings,
        agentPermissionDefault: 'full-access' as const,
        agentPermissionOverrides: {},
        agentCmdOverrides: { claude: override },
        agentPermissionFolders: {
          [restrictedDir]: { default: 'ask' as const }
        }
      }
      await expect(
        assemble({
          cwd: restrictedDir,
          launchCommand: override,
          getSettings: () => settings
        }),
        override
      ).rejects.toThrow(/cannot safely apply folder permission/i)
    }
  })

  it('descends through nested runner and interpreter boundaries before inserting permission flags prior to --', async () => {
    const restrictedDir = join(sandbox, 'nested-runner-interp')
    await mkdir(restrictedDir, { recursive: true })
    const baseSettings = {
      ...getDefaultPersistedState(sandbox).settings,
      agentPermissionDefault: 'full-access' as const,
      agentPermissionOverrides: {},
      agentPermissionFolders: {
        [restrictedDir]: { default: 'ask' as const }
      }
    }

    const nestedOverride = "pnpm exec node ./agent.cjs --model sonnet -- 'Fix bug'"
    const nestedAsk = await assemble({
      cwd: restrictedDir,
      launchCommand: nestedOverride,
      getSettings: () => ({
        ...baseSettings,
        agentCmdOverrides: { claude: nestedOverride }
      })
    })
    const nestedTokens = tokenizeStartupCommand(nestedAsk.spawnOptions.command!, 'posix')
    expect(nestedTokens.ok).toBe(true)
    if (nestedTokens.ok) {
      const dashIndex = nestedTokens.tokens.indexOf('--')
      const modeIndex = nestedTokens.tokens.indexOf('--permission-mode')
      expect(modeIndex).toBeGreaterThan(3)
      expect(dashIndex).toBeGreaterThan(modeIndex)
      expect(nestedTokens.tokens[modeIndex + 1]).toBe('default')
      expect(nestedTokens.tokens.slice(dashIndex)).toEqual(['--', 'Fix bug'])
    }

    const nestedWithBypass =
      "env FOO=1 pnpm exec node ./agent.cjs --dangerously-skip-permissions --model sonnet -- 'Fix bug'"
    const strippedNested = await assemble({
      cwd: restrictedDir,
      launchCommand: nestedWithBypass,
      getSettings: () => ({
        ...baseSettings,
        agentCmdOverrides: { claude: nestedWithBypass }
      })
    })
    expect(strippedNested.spawnOptions.command).not.toContain('--dangerously-skip-permissions')
    const strippedTokens = tokenizeStartupCommand(strippedNested.spawnOptions.command!, 'posix')
    expect(strippedTokens.ok).toBe(true)
    if (strippedTokens.ok) {
      const dashIndex = strippedTokens.tokens.indexOf('--')
      const modeIndex = strippedTokens.tokens.indexOf('--permission-mode')
      expect(modeIndex).toBeGreaterThan(5)
      expect(dashIndex).toBeGreaterThan(modeIndex)
      expect(strippedTokens.tokens[modeIndex + 1]).toBe('default')
      expect(strippedTokens.tokens).toContain('--model')
      expect(strippedTokens.tokens).toContain('sonnet')
      expect(strippedTokens.tokens.slice(dashIndex)).toEqual(['--', 'Fix bug'])
    }
  })
})
