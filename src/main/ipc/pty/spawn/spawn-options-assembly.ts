import { withPiDraftExtension } from './pi-draft-extension'
import { applyAgyTerminalLogin } from '../../../antigravity/credentials/native-credential-slot'
import { suppressDeniedDaemonExtensions } from '../../../agent-hooks/installation/agent-hook-host-settings'
import type { PtyCellSize } from '../../../../shared/terminal/pty/pty-cell-size'
import { withClaudeAgentViewPlugin } from '../../../../shared/agent-hook-listener/providers/claude/view/claude-agent-view-launch'
import {
  resolveStartupShell,
  type AgentStartupShell
} from '../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import {
  detectSequencedSetupAgentGateShell,
  SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV
} from '#shared/agent-launch/startup/setup-agent-sequencing'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { SleepingAgentLaunchConfig } from '#shared/agent-session/lifecycle/agent-session-resume'
import {
  resolveAvailableWindowsTerminalShell,
  resolveLocalWindowsAgentStartupShell
} from '../../../../shared/shell/launch/windows-terminal-shell'
import { resolveEffectiveWindowsTerminalShellAsync } from '../../../pty/shell-startup/git-bash'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import { withCodexStartupImageCommand } from '../../../../shared/agent-launch/startup/codex-startup-image-command'
import { prepareOpenCodePtyLaunch } from '../../../opencode/opencode-pty-launch'
import { planCodexNoDaemonLaunch } from '../../../pty/shell-startup/codex-no-daemon-launch-command'
import { applyAgentWorkspaceTrustToSpawn } from '../../../agent-launch/trust/agent-workspace-trust-spawn'
import type { PtySpawnOptions } from '../../../providers/pty/provider-contract'
import { getWslContextFromWorktreeId } from '../../../providers/local-pty/local-pty-launch-context'
import type { CodexAccountSelectionTarget } from '../../../../shared/agent-accounts/codex/codex-selection-lane'
import { getStartupTerminalIngressIntent } from '../../../pty/host-env/terminal-startup-color-query-replies'
import { promoteAgentTeamsShimPath } from '../../../pty/host-env/path'
import { resolveConfiguredTerminalShellArgs } from '../../../pty/host-env/configured-terminal-shell-args'
import { applyTerminalImageEnvironment } from './terminal-image-environment'
import type { TerminalMcpPaneLaunch } from '../../../mcp-servers/terminal/terminal-mcp-launch'
import { withSpawnTerminalMcpServers } from '../../../mcp-servers/terminal/terminal-mcp-spawn-step'
import { applyFullAccessRuleToSpawn } from './spawn-full-access-rule'
import { applyScopedPermissionToLaunch } from './spawn-scoped-permission'
import type { SessionOptionValue } from '#shared/native-chat/input/native-chat-session-options'
import type { Repo } from '#shared/repository/repo-types'
import { planClaudeRootLaunch } from '../../../../shared/agent-launch/permissions/claude-root-bypass-launch'
import { injectTerminalProjectEnv, resolveTerminalProjectEnv } from './terminal-project-env'
import { keepClaudePluginUpdates } from './claude-plugin-update-env'
import { withClaudeForkResumeFallback } from './claude-fork-resume-fallback'
import { withClaudeNeverPromptedFreshStart } from './claude-never-prompted-resume'
import { withClaudeOwnFolderResume } from './claude-own-folder-resume'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/workspace/identity/floating-workspace-id'
import type { PtySpawnIpcArgs } from './spawn-types'

type TrustInput = Parameters<typeof applyAgentWorkspaceTrustToSpawn>[0]

export type PtySpawnLaunchOptionsInput = {
  args: {
    cols: number
    rows: number
    cell?: PtyCellSize
    launchAgent?: unknown
    command?: string
    commandDelivery?: PtySpawnOptions['commandDelivery']
    startupCommandDelivery?: PtySpawnOptions['startupCommandDelivery']
    worktreeId?: string
    trustWorktreeId?: string
    tabId?: unknown
    connectionId?: string | null
    shellOverride?: string
    telemetry?: { agent_kind?: unknown }
    launchConfig?: PtySpawnIpcArgs['launchConfig']
    resumeProviderSession?: PtySpawnIpcArgs['resumeProviderSession']
    resumeOrigin?: PtySpawnIpcArgs['resumeOrigin']
  }
  env: Record<string, string> | undefined
  /** Mutated: OpenCode prep may add the keys its launch must drop. */
  envToDelete: string[]
  launchCommand: string | undefined
  cwd: string | undefined
  /** Window only: the renderer validated cwd; a daemon re-validates it in its own process. */
  prevalidatedCwd?: string
  isDaemonHostSpawn: boolean
  preAdoptedStablePane: boolean
  isNewSession: boolean
  codexRuntime: CodexAccountSelectionTarget['runtime']
  expectedWslDistro: string | null
  requestedAgentTeamsPath: string | undefined
  selectedCodexHomePath: string | null
  shellOverride: string | undefined
  gitBashAvailable?: boolean
  paneKey: string | null | undefined
  sessionId: string | undefined
  /** Each lane's own admission rule for which caller intents reach the provider. */
  spawnIntent: PtySpawnOptions['spawnIntent']
  /** Host history is sampled before preparation; otherwise read it after OpenCode preparation. */
  historyIsolationEnabled?: boolean
  headlessHost?: boolean
  /** Effective launchConfig to reconcile with host scoped permissions (defaults to `args.launchConfig`). */
  launchConfig?: SleepingAgentLaunchConfig
  /** Explicit per-launch session options, used to preserve explicit permission picks over folder rules. */
  launchSessionOptions?: Readonly<Record<string, SessionOptionValue>>
  /** Per-launch authored CLI arguments override (`null` means no args; `undefined` means Settings default). */
  authoredAgentArgs?: string | null
  /** Per-launch authored extra arguments (for example automation extras). */
  extraAgentArgs?: string
  getSettings?: () => GlobalSettings | undefined
  store:
    | (Omit<NonNullable<TrustInput['store']>, 'getRepo'> & {
        getRepo?: (
          repoId: string
        ) =>
          | (Pick<Repo, 'agentWorkspaceTrust'> & Partial<Pick<Repo, 'id' | 'path' | 'displayName'>>)
          | undefined
      })
    | undefined
  claudeAuth: TrustInput['claudeAuth']
}

function planScopedClaudeRootLaunch(params: {
  scopedCommand: string | undefined
  agent: TuiAgent | undefined
  shell: AgentStartupShell
  isRoot: boolean
  env: Record<string, string>
}): { launchCommand: string | undefined; rootLaunch: ReturnType<typeof planClaudeRootLaunch> } {
  const { scopedCommand, agent, shell, isRoot, env } = params
  const rootOptions = { agent, isRoot, env: [env, process.env] }
  const outerRootLaunch = planClaudeRootLaunch({ ...rootOptions, command: scopedCommand, shell })
  // A setup gate runs the inner command after setup, so root handling must also cover it.
  const sequencedCommand = env[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]
  const gateShell =
    sequencedCommand && scopedCommand ? detectSequencedSetupAgentGateShell(scopedCommand) : null
  const innerRootLaunch =
    sequencedCommand && gateShell
      ? planClaudeRootLaunch({ ...rootOptions, command: sequencedCommand, shell: gateShell })
      : null
  if (innerRootLaunch) {
    env[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV] = innerRootLaunch.command
  }
  return {
    launchCommand: outerRootLaunch?.command ?? scopedCommand,
    rootLaunch: outerRootLaunch ?? innerRootLaunch
  }
}

export async function assemblePtySpawnLaunchOptions(input: PtySpawnLaunchOptionsInput): Promise<{
  spawnOptions: PtySpawnOptions
  env: Record<string, string> | undefined
  launchCommand: string | undefined
  launchConfig: SleepingAgentLaunchConfig | undefined
  /** What the host's MCP server list gave the pane; null when it was left as main leaves it. */
  terminalMcp: TerminalMcpPaneLaunch | null
  /** Run again right before the provider starts it: a team rule can arrive while it waits. */
  applyTeamRules: (spawnOptions: PtySpawnOptions) => void
  /** A never-prompted Claude restore starts fresh, so commit must not publish the saved session. */
  resumeArgvDropped: boolean
}> {
  const { args } = input
  const connectionId = args.connectionId ?? undefined
  const launchAgent = isTuiAgent(args.launchAgent) ? args.launchAgent : undefined
  const isLocalHostShell = !connectionId && input.codexRuntime !== 'wsl'
  const shouldResolveLocalGitBash = isLocalHostShell && input.expectedWslDistro === null
  const resolveLocalShell = (shell: string | undefined) =>
    process.platform === 'win32' && input.gitBashAvailable !== undefined
      ? (resolveAvailableWindowsTerminalShell(shell, input.gitBashAvailable) ?? shell)
      : resolveEffectiveWindowsTerminalShellAsync(shell)
  const effectiveShellOverride =
    shouldResolveLocalGitBash && input.shellOverride !== undefined
      ? await resolveLocalShell(input.shellOverride)
      : input.shellOverride
  const effectiveWindowsShell = shouldResolveLocalGitBash
    ? (effectiveShellOverride ??
      (await resolveLocalShell(input.getSettings?.()?.terminalWindowsShell)))
    : (input.shellOverride ?? input.getSettings?.()?.terminalWindowsShell)
  const shell = resolveStartupShell(
    input.codexRuntime === 'wsl' ? 'linux' : process.platform,
    resolveLocalWindowsAgentStartupShell({
      platform: process.platform,
      isRemote: !isLocalHostShell,
      terminalWindowsShell: effectiveWindowsShell
    })
  )
  const openCodeLaunch = await prepareOpenCodePtyLaunch({
    command: input.launchCommand,
    agent: launchAgent,
    env: input.env,
    envToDelete: input.envToDelete,
    cwd: input.cwd,
    connectionId,
    isFreshLaunch: !input.preAdoptedStablePane && input.launchCommand !== undefined,
    shell,
    ...(input.codexRuntime === 'wsl'
      ? { wsl: { distro: input.expectedWslDistro ?? undefined } }
      : {})
  })
  const settings = input.getSettings?.()
  const env = { ...openCodeLaunch.env }
  if (input.isDaemonHostSpawn && isLocalHostShell && input.expectedWslDistro === null) {
    suppressDeniedDaemonExtensions(env, input.envToDelete, settings)
  }
  const inlineImagesEnabled = applyTerminalImageEnvironment(
    env,
    input.envToDelete,
    launchAgent,
    settings?.terminalInlineImages,
    input.headlessHost
  )
  const neverPrompted = await withClaudeNeverPromptedFreshStart(
    input,
    await withClaudeForkResumeFallback(input, openCodeLaunch.command, launchAgent, shell),
    launchAgent,
    shell
  )
  const resumeCommand = neverPrompted.command
  const projectEnv = connectionId
    ? {}
    : await resolveTerminalProjectEnv(input.store, args.worktreeId)
  const mcp = await withSpawnTerminalMcpServers(input, {
    launchAgent,
    command: await withClaudeOwnFolderResume(input, resumeCommand, launchAgent, shell, {
      ...process.env,
      ...projectEnv,
      ...env
    }),
    env,
    shell,
    connectionId
  })
  const hasPiDraft = env.ORCA_PI_PREFILL || env.ORCA_OMP_PREFILL
  const draftCommand =
    !connectionId && !input.preAdoptedStablePane && mcp.command && hasPiDraft
      ? await withPiDraftExtension(input, mcp.command, env, shell, settings)
      : mcp.command
  const pluginDir = !connectionId ? env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR : undefined
  const viewedCommand =
    pluginDir && draftCommand
      ? withClaudeAgentViewPlugin(draftCommand, pluginDir, shell)
      : draftCommand
  // Reconcile inherited folder permissions before Claude root handling so root hosts never regain bypass flags.
  const scoped = await applyScopedPermissionToLaunch(
    { ...input, launchConfig: input.launchConfig ?? args.launchConfig },
    { launchAgent, command: viewedCommand, env },
    shell
  )
  // Claude exits as root on its bypass switch; only a shell on this host shares main's uid.
  const { launchCommand, rootLaunch } = planScopedClaudeRootLaunch({
    scopedCommand: scoped.command,
    agent: launchAgent,
    shell,
    isRoot: !connectionId && input.codexRuntime !== 'wsl' && process.getuid?.() === 0,
    env
  })
  promoteAgentTeamsShimPath(env, input.requestedAgentTeamsPath)
  const startupIngress = getStartupTerminalIngressIntent(args)
  const spawnOptions: PtySpawnOptions = {
    cols: args.cols,
    rows: args.rows,
    ...(!connectionId && process.platform !== 'win32' && args.cell ? { cell: args.cell } : {}),
    cwd: input.cwd,
    ...(input.prevalidatedCwd && !input.isDaemonHostSpawn
      ? { prevalidatedCwd: input.prevalidatedCwd }
      : {}),
    env,
    // The floating terminal belongs to no workspace, so it keeps the shell's own history (#15942).
    historyIsolationEnabled:
      args.worktreeId !== FLOATING_TERMINAL_WORKTREE_ID &&
      (input.historyIsolationEnabled ?? settings?.terminalScopeHistoryByWorktree ?? true),
    ...(launchAgent ? { launchAgent } : {}),
    ...(input.spawnIntent ? { spawnIntent: input.spawnIntent } : {}),
    ...(input.isNewSession ? { isNewSession: true } : {}),
    ...(rootLaunch ? { startupNotice: rootLaunch.notice } : {}),
    ...(args.commandDelivery !== undefined ? { commandDelivery: args.commandDelivery } : {}),
    ...(args.worktreeId !== undefined ? { worktreeId: args.worktreeId } : {}),
    ...(startupIngress ? { startupIngress } : {}),
    envToDelete: input.envToDelete
  }
  if (!connectionId && !input.isDaemonHostSpawn) {
    spawnOptions.codexHomePathOverride = { value: input.selectedCodexHomePath }
  }
  const noDaemonLaunch = planCodexNoDaemonLaunch({
    command: launchCommand,
    executesOnThisHost: !connectionId && input.codexRuntime !== 'wsl',
    shellOverride: effectiveShellOverride,
    env,
    envToDelete: input.envToDelete,
    cwd: input.cwd
  })
  const command = noDaemonLaunch ? await noDaemonLaunch : launchCommand
  if (command !== undefined) {
    spawnOptions.command =
      !connectionId && inlineImagesEnabled && !input.envToDelete.includes('KITTY_WINDOW_ID')
        ? withCodexStartupImageCommand(command, shell)
        : command
  }
  if (args.startupCommandDelivery !== undefined) {
    spawnOptions.startupCommandDelivery = args.startupCommandDelivery
  }
  const trustWrite = applyAgentWorkspaceTrustToSpawn({
    launchAgent: args.launchAgent,
    worktreeId: args.worktreeId,
    trustWorktreeId: args.trustWorktreeId,
    cwd: input.cwd,
    store: input.store,
    isFreshLaunch: !input.preAdoptedStablePane && launchCommand !== undefined,
    settings: input.getSettings?.(),
    env,
    claudeAuth: input.claudeAuth,
    wslDistro: input.expectedWslDistro,
    connectionId: connectionId ?? null,
    codexHome: input.selectedCodexHomePath,
    spawnOptions
  })
  if (trustWrite) {
    await trustWrite
  }
  if (input.paneKey) {
    spawnOptions.paneKey = input.paneKey
  }
  if (typeof args.tabId === 'string' && args.tabId.length > 0 && args.tabId.length <= 512) {
    spawnOptions.tabId = args.tabId
  }
  if (input.sessionId !== undefined) {
    spawnOptions.sessionId = input.sessionId
  }
  if (!connectionId) {
    if (isLocalHostShell && input.isDaemonHostSpawn) {
      applyAgyTerminalLogin(env, projectEnv)
    }
    injectTerminalProjectEnv(projectEnv, spawnOptions, env)
    await keepClaudePluginUpdates(input, spawnOptions, projectEnv, shell)
    // Daemon spawns must honor saved Windows shell preference too.
    if (effectiveShellOverride !== undefined) {
      spawnOptions.shellOverride = effectiveShellOverride
    }
    spawnOptions.terminalShellArgs = resolveConfiguredTerminalShellArgs({
      connectionId,
      requestedShellOverride: args.shellOverride,
      launchCommand,
      settings: input.getSettings?.()
    })
    if (process.platform === 'win32') {
      // Preserve the PowerShell implementation choice across both provider paths.
      spawnOptions.terminalWindowsWslDistro = input.expectedWslDistro
      spawnOptions.terminalWindowsPowerShellImplementation = input.getSettings
        ? (input.getSettings()?.terminalWindowsPowerShellImplementation ?? 'auto')
        : undefined
      // Inherited ORIGINAL_PATH makes login Git Bash discard this launch's prepended PATH.
      if (
        shouldResolveLocalGitBash &&
        (input.isDaemonHostSpawn || !getWslContextFromWorktreeId(args.worktreeId)) &&
        spawnOptions.env?.ORIGINAL_PATH === undefined &&
        !input.envToDelete.includes('ORIGINAL_PATH')
      ) {
        input.envToDelete.push('ORIGINAL_PATH')
      }
    }
  }
  const applyTeamRules = (options: PtySpawnOptions): void =>
    applyFullAccessRuleToSpawn(input, options, shell)
  applyTeamRules(spawnOptions)
  if (spawnOptions.env !== env) {
    // Project variables gave the options their own copy; the launch keeps this one.
    applyTeamRules({ ...spawnOptions, env })
  }
  return {
    spawnOptions,
    env,
    launchCommand,
    launchConfig: scoped.launchConfig,
    terminalMcp: mcp.pane,
    applyTeamRules,
    resumeArgvDropped: neverPrompted.resumeArgvDropped
  }
}
