import * as claude from './claude-agent-view'
import { resolveSetupAgentSequenceLaunchCommand } from '../../../shared/agent-launch/startup/setup-agent-sequencing'
import {
  detectExplicitPiAgentKindFromCommand,
  isPiCompatibleAgentType
} from '../../../shared/agent-launch/catalog/pi-agent-kind'
import { applyTerminalGitCredentialPromptGuard } from '#shared/git/commands/terminal-git-credential-guard'
import { ensureOpenCodeStartupPromptForLaunch } from '../../opencode/startup-prompts/opencode-startup-prompt-installer'
import { mimoCodeHookService } from '../../mimo/hook-service'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { ensureMuseManagedHooksForConfigHome } from '../../agent-hooks/installation/managed-agent-hook-registry'
import { getLoadedWslHookRelayManager } from '../../agent-hooks/wsl-relay/lazy-wsl-hook-relay'
import { wslInteropHealthMonitor } from '../../wsl/execution/wsl-interop-health'
import { piTitlebarExtensionService } from '../../pi/managed-extensions/titlebar-extension-service'
import {
  prependOrcaCliDirToChildPath,
  recordWindowsPtyCliPathPrefix
} from '../../cli/launchers/orca-cli-child-path'
import { appendAgentFallbackDirsToChildPath } from '../../managed-agent-cli/managed-agent-cli-registry'
import { resolveTerminalBrowserCommand } from './terminal-browser-command'
import { getManagedWslCliDir, getWslCliCommandName } from '../../cli/wsl/wsl-managed-cli'
import { stripLegacyTerminalShimEnv } from '../shell-startup/legacy-terminal-shim-dir'
import { mergePersistedWindowsPath } from '../environment/windows-environment-path'
import { resolveCodexShellLaunchPreflightCommand } from '../shell-startup/codex-shell-launch-preflight'
import { scheduleCodexHookReconcile } from '../../codex/hooks/reconciliation/codex-hook-reconcile'
import { buildLaunchProxyEnv } from '../../../shared/network/network-proxy'
import { isTuiAgentEnabled } from '../../../shared/agent-launch/catalog/tui-agent-selection'
import type { PtyHookSelection } from '../../agent-hooks/installation/agent-hook-host-settings'
import type { BuildPtyHostEnvOptions } from './types'
import { toWindowsWslUncPath } from '#shared/file-access/wsl-paths'
import { parseWslPath } from '../../wsl/filesystem/unc-path-access'
import { stripInheritedOrcaCodexHomeOverride } from './codex-home'
import {
  clearPiAgentShadowEnv,
  exposePiManagedExtensionEnv,
  isMimoLaunchCommand,
  resolveMimocodeSourceConfigDir,
  resolvePiAgentSourceDir,
  resolveScopedPiAgentSourceDir
} from './pi-agent'
import { restoreOrStripOverlayEnv } from '../../../shared/agent-launch/startup/agent-overlay-env'
import { AGENT_HOOK_RUNTIME_ENV_KEYS } from './spawn-env-keys'
import { CLAUDE_HOOK_PLUGIN_DIR_ENV } from '../../../shared/agent-hook-listener/providers/claude/claude-hook-plugin'
import { applyManagedDataAccountEnvironment } from '../../managed-data-accounts/launch-environment'
import { applyOpenCodeStatusPluginEnv, captureOpenCodeSourceConfig } from './opencode-config'
import { applyRemoteViewerClipboardEnv } from './remote-viewer-clipboard-env'
import { applyCustomCliHookPresetEnv } from './custom-cli-hook-env'

function applyAccountOverlayForHostEnv(
  baseEnv: Record<string, string>,
  opts: BuildPtyHostEnvOptions & PtyHookSelection,
  command: string | undefined
): void {
  const { museConfigHome } = applyManagedDataAccountEnvironment(baseEnv, {
    ...opts,
    launchCommand: command
  })
  // Account overlay still fills variables the preset leaves unset; preset-set variables always win.
  if (opts.customTerminalAgentId && opts.customTerminalEnv) {
    for (const [key, value] of Object.entries(opts.customTerminalEnv)) {
      baseEnv[key] = value
    }
  }
  ensureMuseManagedHooksForPty(opts.customTerminalAgentId ? undefined : museConfigHome, opts)
}

function applyAgentViewEnvForHostEnv(
  baseEnv: Record<string, string>,
  opts: BuildPtyHostEnvOptions & PtyHookSelection,
  claudeAllowed: boolean | undefined
): void {
  if (opts.customTerminalAgentId) {
    return
  }
  const viewOptions = claudeAllowed ? opts : { ...opts, agentStatusHooksEnabled: false }
  claude.applyClaudeAgentViewEnv(baseEnv, viewOptions)
}

function applyClaudeHookPluginEnvForHostEnv(
  baseEnv: Record<string, string>,
  opts: BuildPtyHostEnvOptions & PtyHookSelection,
  claudeAllowed: boolean | undefined
): void {
  if (claudeAllowed && !opts.customTerminalAgentId) {
    claude.applyClaudeHookPluginEnv(baseEnv, opts)
  }
}

function ensureMuseManagedHooksForPty(
  museConfigHome: string | undefined,
  opts: Pick<
    BuildPtyHostEnvOptions & PtyHookSelection,
    'isWsl' | 'agentStatusHooksEnabled' | 'disabledTuiAgents' | 'allowLocalHook'
  >
): void {
  if (
    opts.isWsl ||
    !museConfigHome ||
    !opts.agentStatusHooksEnabled ||
    !isTuiAgentEnabled('muse', opts.disabledTuiAgents) ||
    opts.allowLocalHook?.('muse') === false
  ) {
    return
  }
  try {
    ensureMuseManagedHooksForConfigHome(museConfigHome)
  } catch (error) {
    console.warn('[muse] Failed to install managed hooks for Muse account:', error)
  }
}

/** Mutate host-local PTY environment only for local execution; SSH cannot use these loopback endpoints or filesystem paths. */
export function buildPtyHostEnv(
  id: string,
  baseEnv: Record<string, string>,
  opts: BuildPtyHostEnvOptions & PtyHookSelection
): Record<string, string> {
  mergePersistedWindowsPath(baseEnv)
  Object.assign(baseEnv, buildLaunchProxyEnv(opts.networkProxySettings, opts.explicitEnv))

  const { allowLocalHook, disabledTuiAgents } = opts
  const openCode = captureOpenCodeSourceConfig(baseEnv, opts.userDataPath, allowLocalHook)
  const command = resolveSetupAgentSequenceLaunchCommand(baseEnv, opts.launchCommand)
  applyAccountOverlayForHostEnv(baseEnv, opts, command)
  const claudeAllowed = allowLocalHook?.('claude') !== false || opts.awaitingHookDecision
  applyAgentViewEnvForHostEnv(baseEnv, opts, claudeAllowed)
  const explicitPiAgentKind = isPiCompatibleAgentType(opts.launchAgent)
    ? opts.launchAgent
    : opts.launchAgent === undefined
      ? detectExplicitPiAgentKindFromCommand(command)
      : null
  const piAgentKind = explicitPiAgentKind ?? 'pi'
  const hasLaunchCommand = Boolean(command?.trim())

  // Unattended agents must fail instead of waiting on OS credential prompts.
  applyTerminalGitCredentialPromptGuard(baseEnv, {
    launchCommand: command,
    isUnattended: opts.launchAgent !== undefined,
    deferGitConfigGuardToHost: opts.deferGitConfigGuardToDaemon
  })

  const shouldPrepareOmpShadow = piAgentKind === 'omp' || !hasLaunchCommand
  // Pi/OMP source shadows are agent-scoped to avoid cross-agent extension state.
  const preexistingPiAgentDir = resolvePiAgentSourceDir(baseEnv, 'pi')
  const preexistingOmpAgentDir =
    piAgentKind === 'omp'
      ? resolvePiAgentSourceDir(baseEnv, 'omp')
      : resolveScopedPiAgentSourceDir(baseEnv, 'omp')
  const preexistingPrimeAgentDir =
    piAgentKind === 'prime-agent'
      ? resolvePiAgentSourceDir(baseEnv, 'prime-agent')
      : resolveScopedPiAgentSourceDir(baseEnv, 'prime-agent')

  const openCodeAgent = opts.customTerminalAgentId
    ? undefined
    : applyOpenCodeStatusPluginEnv(id, baseEnv, openCode, opts, command)
  // Older builds redirected MIMOCODE_HOME; a nested pane must not inherit that overlay.
  restoreOrStripOverlayEnv(baseEnv, {
    primary: 'MIMOCODE_HOME',
    overlay: 'ORCA_MIMOCODE_HOME',
    source: 'ORCA_MIMOCODE_SOURCE_HOME'
  })
  restoreOrStripOverlayEnv(baseEnv, {
    primary: 'MIMOCODE_CONFIG_DIR',
    overlay: 'ORCA_MIMOCODE_CONFIG_DIR',
    source: 'ORCA_MIMOCODE_SOURCE_CONFIG_DIR',
    preserveExplicitPrimary: true
  })
  const mimoSourceConfigDir = resolveMimocodeSourceConfigDir(baseEnv)
  if (opts.agentStatusHooksEnabled && isMimoLaunchCommand(command)) {
    mimoCodeHookService.carryOverLegacyAuth({ ...process.env, ...baseEnv })
    const overlay =
      (allowLocalHook?.('mimo-code') ?? true)
        ? mimoCodeHookService.buildPtyEnv(id, mimoSourceConfigDir).MIMOCODE_CONFIG_DIR
        : undefined
    if (overlay && overlay !== mimoSourceConfigDir) {
      baseEnv.MIMOCODE_CONFIG_DIR = overlay
      baseEnv.ORCA_MIMOCODE_CONFIG_DIR = overlay
      if (mimoSourceConfigDir) {
        baseEnv.ORCA_MIMOCODE_SOURCE_CONFIG_DIR = mimoSourceConfigDir
      }
    }
  }

  // Remove inherited hook coordinates before injecting the owning pane's receiver.
  claude.stripInheritedClaudePluginDir(baseEnv, CLAUDE_HOOK_PLUGIN_DIR_ENV)
  for (const key of AGENT_HOOK_RUNTIME_ENV_KEYS) {
    delete baseEnv[key]
  }
  const wslHookRelay =
    opts.isWsl && opts.agentStatusHooksEnabled
      ? (opts.wslHookRelay ?? getLoadedWslHookRelayManager())
      : null
  if (opts.agentStatusHooksEnabled || opts.awaitingHookDecision) {
    Object.assign(baseEnv, agentHookServer.buildPtyEnv(opts.awaitingHookDecision))
    applyClaudeHookPluginEnvForHostEnv(baseEnv, opts, claudeAllowed)
    if (wslHookRelay) {
      // Windows loopback is outside WSL's NAT namespace; use the guest relay endpoint.
      const distro = opts.wslDistro ?? null
      const wslLaunchKind =
        explicitPiAgentKind === 'pi' || explicitPiAgentKind === 'omp'
          ? explicitPiAgentKind
          : undefined
      wslHookRelay.ensureForDistro(distro, opts.selectedCodexHomePath, wslLaunchKind)
      const guestEndpoint = wslHookRelay.getGuestEndpointFilePath(distro)
      if (guestEndpoint) {
        baseEnv.ORCA_AGENT_HOOK_ENDPOINT = guestEndpoint
      }
      const guestOptions = { ...opts, ...opts.wslClaudePreparation }
      if (!opts.customTerminalAgentId) {
        claude.applyWslClaudeAgentViewEnv(baseEnv, guestOptions, wslHookRelay, distro)
      }
      // OpenCode must load status hooks from its guest-resident overlay.
      const opencodeOverlayDir = openCodeAgent
        ? wslHookRelay.getOpenCodeOverlayDir(distro, openCodeAgent)
        : null
      if (opencodeOverlayDir) {
        baseEnv.OPENCODE_CONFIG_DIR = opencodeOverlayDir
        baseEnv.ORCA_OPENCODE_CONFIG_DIR = opencodeOverlayDir
        delete baseEnv.ORCA_OPENCODE_SOURCE_CONFIG_DIR
      } else {
        // Only guest overlays belong in WSL; otherwise let OpenCode use its guest config.
        delete baseEnv.OPENCODE_CONFIG_DIR
        delete baseEnv.ORCA_OPENCODE_CONFIG_DIR
        delete baseEnv.ORCA_OPENCODE_SOURCE_CONFIG_DIR
      }
    }
  }

  // Preserve the user's Pi config/session root; install only Orca-owned extension files.
  const locate = (agent: 'pi' | 'omp') => opts.awaitingHookDecision && !allowLocalHook?.(agent)
  if (opts.agentStatusHooksEnabled || opts.awaitingHookDecision) {
    clearPiAgentShadowEnv(baseEnv, 'pi')
    clearPiAgentShadowEnv(baseEnv, 'omp')
    clearPiAgentShadowEnv(baseEnv, 'prime-agent')
    // Bare shells must not create agent homes; use existing Pi/OMP directories or userData for OMP status (#10196).
    if (piAgentKind === 'pi' && isTuiAgentEnabled('pi', disabledTuiAgents)) {
      const piEnv = piTitlebarExtensionService.buildPtyEnv(id, preexistingPiAgentDir, 'pi', {
        waiting: opts.pendingPlugins || locate('pi'),
        materializeDefaultHome: explicitPiAgentKind === 'pi',
        includeStatusExtension: allowLocalHook?.('pi'),
        cliOnPath: opts.pendingPlugins || opts.agentsOnPath?.has('pi') === true
      })
      Object.assign(baseEnv, piEnv)
      exposePiManagedExtensionEnv(baseEnv, 'pi', piEnv)
    }

    if (shouldPrepareOmpShadow && isTuiAgentEnabled('omp', disabledTuiAgents)) {
      const ompEnv = piTitlebarExtensionService.buildPtyEnv(id, preexistingOmpAgentDir, 'omp', {
        waiting: locate('omp'),
        materializeDefaultHome: explicitPiAgentKind === 'omp',
        includeStatusExtension: allowLocalHook?.('omp'),
        bareWslShell: opts.isWsl && explicitPiAgentKind !== 'omp',
        cliOnPath: opts.agentsOnPath?.has('omp') === true,
        // WSL loads the host-rooted managed extension through drvfs; guest storage stays separate.
        ...(opts.isWsl
          ? { configDirName: '.omp' }
          : baseEnv.PI_CONFIG_DIR !== undefined
            ? { configDirName: baseEnv.PI_CONFIG_DIR }
            : {})
      })
      Object.assign(baseEnv, ompEnv)
      exposePiManagedExtensionEnv(baseEnv, 'omp', ompEnv)
    } else if (shouldPrepareOmpShadow) {
      // Keep guarded OMP launches supplied with a fresh config even when its
      // managed status extension is disabled.
      Object.assign(baseEnv, piTitlebarExtensionService.buildFreshOmpEnv())
    }

    if (
      piAgentKind === 'prime-agent' &&
      !opts.isWsl &&
      isTuiAgentEnabled('prime-agent', disabledTuiAgents) &&
      allowLocalHook?.('prime-agent') !== false
    ) {
      const primeEnv = piTitlebarExtensionService.buildPtyEnv(
        id,
        preexistingPrimeAgentDir,
        'prime-agent',
        { materializeDefaultHome: explicitPiAgentKind === 'prime-agent' }
      )
      Object.assign(baseEnv, primeEnv)
      exposePiManagedExtensionEnv(baseEnv, 'prime-agent', primeEnv)
    }

    applyCustomCliHookPresetEnv(id, baseEnv, opts, preexistingPiAgentDir)
  } else {
    for (const name of ['PI', 'OMP']) {
      restoreOrStripOverlayEnv(baseEnv, {
        primary: 'PI_CODING_AGENT_DIR',
        overlay: `ORCA_${name}_CODING_AGENT_DIR`,
        source: `ORCA_${name}_SOURCE_AGENT_DIR`
      })
    }
    if (shouldPrepareOmpShadow) {
      Object.assign(baseEnv, piTitlebarExtensionService.buildFreshOmpEnv())
    }
    delete baseEnv.ORCA_OMP_STATUS_EXTENSION
    delete baseEnv.ORCA_PRIME_AGENT_SOURCE_AGENT_DIR
    delete baseEnv.ORCA_PRIME_AGENT_STATUS_EXTENSION
  }

  if (wslHookRelay) {
    const distro = opts.wslDistro ?? null
    if (explicitPiAgentKind === 'pi') {
      const guestPiDir = wslHookRelay.getGuestAgentPath(distro, 'pi')
      if (guestPiDir) {
        baseEnv.ORCA_PI_SOURCE_AGENT_DIR = guestPiDir
      }
    } else if (explicitPiAgentKind === 'omp') {
      const guestOmpExtension = wslHookRelay.getGuestAgentPath(distro, 'omp')
      if (guestOmpExtension) {
        baseEnv.ORCA_OMP_STATUS_EXTENSION = guestOmpExtension
      }
    }
  }

  // Keep managed Codex home selection PTY-scoped across dev/prod instances.
  if (opts.skipCodexHomeEnv) {
    delete baseEnv.CODEX_HOME
    delete baseEnv.ORCA_CODEX_HOME
    delete baseEnv.ORCA_CODEX_LAUNCH_PREFLIGHT
  } else if (opts.selectedCodexHomePath) {
    let launchHome = opts.selectedCodexHomePath
    const distro = opts.wslDistro
    if (opts.isWsl && distro) {
      // Older daemons require the exact launch spelling before forwarding the guest home.
      const home = parseWslPath(launchHome)
      if (home && home.distro !== distro && home.distro.toLowerCase() === distro.toLowerCase()) {
        launchHome = toWindowsWslUncPath(home.linuxPath, distro)
      }
    }
    baseEnv.CODEX_HOME = launchHome
    // Startup files may re-export CODEX_HOME; wrappers restore this pane's selected runtime home.
    baseEnv.ORCA_CODEX_HOME = launchHome
    const preflightCommand = resolveCodexShellLaunchPreflightCommand({
      hooksEnabled:
        opts.agentStatusHooksEnabled &&
        isTuiAgentEnabled('codex', disabledTuiAgents) &&
        (opts.isWsl || (allowLocalHook?.('codex') ?? true)),
      isPackaged: opts.isPackaged,
      isWsl: opts.isWsl,
      managedHomePath: opts.selectedCodexHomePath,
      resourcesPath: opts.resourcesPath
    })
    if (preflightCommand) {
      baseEnv.ORCA_CODEX_LAUNCH_PREFLIGHT = preflightCommand
    } else {
      delete baseEnv.ORCA_CODEX_LAUNCH_PREFLIGHT
    }
  } else if (opts.stripInheritedOrcaCodexHome) {
    stripInheritedOrcaCodexHomeOverride(baseEnv)
    delete baseEnv.ORCA_CODEX_LAUNCH_PREFLIGHT
  } else {
    delete baseEnv.ORCA_CODEX_LAUNCH_PREFLIGHT
  }

  if (!opts.isWsl && (allowLocalHook?.('codex') ?? true)) {
    // Native panes may run Codex later by typing it; recheck hooks against any updated Codex install.
    scheduleCodexHookReconcile()
  }

  // An inherited WSL CLI path belongs to another launch.
  delete baseEnv.ORCA_WSL_CLI_DIR
  // WSL wrapper state and development CLI routing require the owning instance's userData root.
  if (opts.isWsl) {
    wslInteropHealthMonitor.noteActivity(opts.wslDistro ?? null)
    baseEnv.ORCA_USER_DATA_PATH = opts.userDataPath
    // Advertise the managed WSL CLI name for agent guidance.
    baseEnv.ORCA_CLI_COMMAND = getWslCliCommandName(opts.isPackaged)
    const managedCliDir = getManagedWslCliDir(opts)
    if (managedCliDir) {
      baseEnv.ORCA_WSL_CLI_DIR = managedCliDir
    }
  } else {
    if (!opts.isPackaged) {
      baseEnv.ORCA_USER_DATA_PATH ??= opts.userDataPath
    }
    delete baseEnv.ORCA_CLI_COMMAND
  }
  const cliLauncher = prependOrcaCliDirToChildPath(baseEnv, {
    isPackaged: opts.isPackaged,
    userDataPath: opts.userDataPath,
    resourcesPath: opts.resourcesPath
  })
  recordWindowsPtyCliPathPrefix(baseEnv, opts.isWsl ? null : cliLauncher)
  appendAgentFallbackDirsToChildPath(baseEnv, process.platform, {
    includeCodexAppFallback: !opts.isWsl
  })

  if (
    opts.routeBrowserOpensToClient === true &&
    baseEnv.BROWSER === undefined &&
    process.env.BROWSER === undefined
  ) {
    baseEnv.BROWSER = opts.isWsl
      ? getWslCliCommandName(opts.isPackaged)
      : resolveTerminalBrowserCommand(cliLauncher)
  }
  // Browser-relayed, headless, and paired desktop hosts can all have viewers on another machine (#74772).
  applyRemoteViewerClipboardEnv(baseEnv, {
    launchAgent: opts.launchAgent,
    viewerIsRemote: opts.routeBrowserOpensToClient === true,
    hasPairedRemoteClients: opts.hasPairedRemoteClients,
    hostAllowsOsc52Clipboard: opts.hostAllowsOsc52Clipboard,
    shellPath: opts.shellPath
  })

  // Scrub after prepends: sparse daemon env may make them reread unsanitized ambient PATH.
  stripLegacyTerminalShimEnv(baseEnv, process.platform)

  if (!opts.isWsl) {
    ensureOpenCodeStartupPromptForLaunch(baseEnv)
  }
  return baseEnv
}
