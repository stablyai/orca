import type { PtySpawnLaunchOptionsInput } from './spawn-launch-options-input'
import { withClaudeAgentViewPlugin } from '../../../../shared/agent-hook-listener/providers/claude/view/claude-agent-view-launch'
import { resolveStartupShell } from '../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import {
  resolveAvailableWindowsTerminalShell,
  resolveLocalWindowsAgentStartupShell
} from '../../../../shared/shell/launch/windows-terminal-shell'
import { resolveEffectiveWindowsTerminalShellAsync } from '../../../pty/shell-startup/git-bash'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import { withCodexStartupImageCommand } from '../../../../shared/agent-launch/startup/codex-startup-image-command'
import { prepareOpenCodePtyLaunch } from '../../../opencode/opencode-pty-launch'
import { planCodexNoDaemonLaunch } from '../../../pty/shell-startup/codex-no-daemon-launch-command'
import { applyAgentWorkspaceTrustToSpawn } from '../../../agent-launch/trust/agent-workspace-trust-spawn'
import type { PtySpawnOptions } from '../../../providers/pty/provider-contract'
import { getStartupTerminalIngressIntent } from '../host-env/terminal-startup-color-query-replies'
import { promoteAgentTeamsShimPath } from '../host-env/path'
import { resolveConfiguredTerminalShellArgs } from '../host-env/configured-terminal-shell-args'
import { ptySizes } from '../delivery/visibility-state'
import { shouldSeedPreAttachPtySize } from '../delivery/attached-pty-size'
import { applyTerminalImageEnvironment } from './terminal-image-environment'
import type { TerminalMcpPaneLaunch } from '../../../mcp-servers/terminal/terminal-mcp-launch'
import { withSpawnTerminalMcpServers } from '../../../mcp-servers/terminal/terminal-mcp-spawn-step'
import { planClaudeRootLaunch } from '../../../../shared/agent-launch/permissions/claude-root-bypass-launch'
import { captureWorkerLifecycleLaunch } from '../../../pty/worker-lifecycle/worker-lifecycle-pending-launch'
import { SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV } from '../../../../shared/agent-launch/startup/setup-agent-sequencing'
import { injectTerminalProjectEnv } from './terminal-project-env'

export type { PtySpawnLaunchOptionsInput } from './spawn-launch-options-input'

export async function assemblePtySpawnLaunchOptions(input: PtySpawnLaunchOptionsInput): Promise<{
  spawnOptions: PtySpawnOptions
  env: Record<string, string> | undefined
  launchCommand: string | undefined
  /** What the host's MCP server list gave the pane; null when it was left as main leaves it. */
  terminalMcp: TerminalMcpPaneLaunch | null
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
  const inlineImagesEnabled = applyTerminalImageEnvironment(
    env,
    input.envToDelete,
    launchAgent,
    settings?.terminalInlineImages,
    input.headlessHost
  )
  const mcp = await withSpawnTerminalMcpServers(input, {
    launchAgent,
    command: openCodeLaunch.command,
    env,
    shell,
    connectionId
  })
  const pluginDir = !connectionId ? env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR : undefined
  const viewedCommand =
    pluginDir && mcp.command
      ? withClaudeAgentViewPlugin(mcp.command, pluginDir, shell)
      : mcp.command
  // Claude exits as root on its bypass switch; only a shell on this host shares main's uid.
  const rootLaunch = planClaudeRootLaunch({
    command: viewedCommand,
    agent: launchAgent,
    shell,
    isRoot: !connectionId && input.codexRuntime !== 'wsl' && process.getuid?.() === 0,
    env: [env, process.env]
  })
  const launchCommand = rootLaunch?.command ?? viewedCommand
  promoteAgentTeamsShimPath(env, input.requestedAgentTeamsPath)
  const spawnOptions: PtySpawnOptions = {
    cols: args.cols,
    rows: args.rows,
    cwd: input.cwd,
    ...(input.prevalidatedCwd && !input.isDaemonHostSpawn
      ? { prevalidatedCwd: input.prevalidatedCwd }
      : {}),
    env,
    historyIsolationEnabled:
      input.historyIsolationEnabled ?? settings?.terminalScopeHistoryByWorktree ?? true,
    ...(input.isNewSession ? { isNewSession: true } : {}),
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
  const decorateCommand = (text: string): string =>
    !connectionId && inlineImagesEnabled && !input.envToDelete.includes('KITTY_WINDOW_ID')
      ? withCodexStartupImageCommand(text, shell)
      : text
  if (command !== undefined) {
    spawnOptions.command = decorateCommand(command)
  }
  if (rootLaunch) {
    spawnOptions.startupNotice = rootLaunch.notice
  }
  if (args.commandDelivery !== undefined) {
    spawnOptions.commandDelivery = args.commandDelivery
  }
  if (args.startupCommandDelivery !== undefined) {
    spawnOptions.startupCommandDelivery = args.startupCommandDelivery
  }
  if (launchAgent) {
    spawnOptions.launchAgent = launchAgent
  }
  if (args.worktreeId !== undefined) {
    spawnOptions.worktreeId = args.worktreeId
  }
  if (input.spawnIntent) {
    spawnOptions.spawnIntent = input.spawnIntent
  }
  const startupIngress = getStartupTerminalIngressIntent(args)
  if (startupIngress) {
    spawnOptions.startupIngress = startupIngress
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
    if (input.getSettings?.()?.experimentalRustTerminalHost === true) {
      spawnOptions.useRustPtyHost = true
    }
    await injectTerminalProjectEnv({
      store: input.store,
      worktreeId: args.worktreeId,
      spawnOptions,
      env
    })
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
    }
  }
  // Inspect the final project environment before selecting the restricted launch.
  if (command !== undefined) {
    if (launchAgent === 'codex' && input.cwd) {
      spawnOptions.workerLifecycle = await captureWorkerLifecycleLaunch({
        command,
        shell,
        shellOverride: effectiveShellOverride,
        env,
        envToDelete: input.envToDelete,
        cwd: input.cwd,
        executesOnThisHost: !connectionId && input.codexRuntime !== 'wsl',
        freshTerminal: input.isNewSession && !input.preAdoptedStablePane,
        customWrapper: env[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV] !== undefined,
        supportedOwner:
          input.workerLifecycleSupported === true && spawnOptions.useRustPtyHost !== true,
        sessionId: input.sessionId,
        paneKey: input.paneKey,
        decorateCommand
      })
    }
  }
  if (spawnOptions.workerLifecycle) {
    spawnOptions.commandDelivery = 'provider'
    spawnOptions.startupCommandDelivery = 'shell-ready'
  }
  return { spawnOptions, env, launchCommand, terminalMcp: mcp.pane }
}

export type PtySpawnSizeSeed = {
  cachedBeforeAttach: { cols: number; rows: number } | undefined
  /** The request was a default or a hidden placeholder, not a measured grid. */
  startGridUnmeasured: boolean
  rollback: (options?: { reattachId?: string; exitedBeforeSpawnReply?: boolean }) => void
}

/** Samples and seeds geometry only when preparation reaches this resource. */
export function seedPtySpawnSize(input: {
  sessionId: string | undefined
  sessionAppId: string | undefined
  isFreshSessionId: boolean
  requestIsUnmeasured: boolean
  startGridUnmeasured: boolean
  cols: number
  rows: number
}): PtySpawnSizeSeed {
  const key = input.sessionAppId ?? input.sessionId
  const cachedBeforeAttach = key !== undefined ? ptySizes.get(key) : undefined
  if (
    input.sessionId !== undefined &&
    shouldSeedPreAttachPtySize({
      isFreshSessionId: input.isFreshSessionId,
      hasCachedSize: cachedBeforeAttach !== undefined,
      requestIsUnmeasured: input.requestIsUnmeasured
    })
  ) {
    // Daemon output can precede the reply; the grid must exist before byte zero.
    ptySizes.set(key!, { cols: input.cols, rows: input.rows })
  }
  return {
    cachedBeforeAttach,
    startGridUnmeasured: input.startGridUnmeasured,
    rollback: (options) => {
      if (input.sessionId === undefined || key === options?.reattachId) {
        return
      }
      if (cachedBeforeAttach && !options?.exitedBeforeSpawnReply) {
        ptySizes.set(key!, cachedBeforeAttach)
      } else {
        ptySizes.delete(key!)
      }
    }
  }
}

/** Takes the acquired seed so teardown and outer failure cannot restore it twice. */
export function restoreProvisionalPtySize(
  state: { provisionalPtySize: PtySpawnSizeSeed | undefined },
  options?: Parameters<PtySpawnSizeSeed['rollback']>[0]
): void {
  const seed = state.provisionalPtySize
  state.provisionalPtySize = undefined
  seed?.rollback(options)
}
