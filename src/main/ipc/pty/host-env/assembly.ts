import { applyClaudeAgentViewEnv, stripInheritedClaudePluginDir } from './claude-agent-view'
import { resolveSetupAgentSequenceLaunchCommand } from '../../../../shared/agent-launch/startup/setup-agent-sequencing'
import {
  detectExplicitPiAgentKindFromCommand,
  isPiCompatibleAgentType
} from '../../../../shared/agent-launch/catalog/pi-agent-kind'
import { applyTerminalGitCredentialPromptGuard } from '../../../../shared/shell/launch/terminal-git-credential-guard'
import { ensureOpenCodeStartupPromptForLaunch } from '../../../opencode/startup-prompts/opencode-startup-prompt-installer'
import { mimoCodeHookService } from '../../../mimo/hook-service'
import { agentHookServer } from '../../../agent-hooks/server/agent-hook-server'
import { getLoadedWslHookRelayManager } from '../../../agent-hooks/wsl-relay/lazy-wsl-hook-relay'
import { wslInteropHealthMonitor } from '../../../wsl/execution/wsl-interop-health'
import { piTitlebarExtensionService } from '../../../pi/managed-extensions/titlebar-extension-service'
import { prependOrcaCliDirToChildPath } from '../../../cli/launchers/orca-cli-child-path'
import { appendManagedAgentDirsToChildPath } from '../../../managed-agent-cli/managed-agent-cli-registry'
import { resolveTerminalBrowserCommand } from './terminal-browser-command'
import { getManagedWslCliDir, getWslCliCommandName } from '../../../cli/wsl/wsl-managed-cli'
import { stripLegacyTerminalShimEnv } from '../../../pty/shell-startup/legacy-terminal-shim-dir'
import { mergePersistedWindowsPath } from '../../../pty/environment/windows-environment-path'
import { resolveCodexShellLaunchPreflightCommand } from '../../../pty/shell-startup/codex-shell-launch-preflight'
import { scheduleCodexHookReconcile } from '../../../codex/hooks/reconciliation/codex-hook-reconcile'
import { buildConfiguredProxyEnv } from '../../../../shared/network/network-proxy'
import { isTuiAgentEnabled } from '../../../../shared/agent-launch/catalog/tui-agent-selection'
import type { BuildPtyHostEnvOptions } from './types'
import { stripInheritedOrcaCodexHomeOverride } from './codex-home'
import {
  clearPiAgentShadowEnv,
  exposePiManagedExtensionEnv,
  isMimoLaunchCommand,
  resolveMimocodeSourceConfigDir,
  resolvePiAgentSourceDir,
  resolveScopedPiAgentSourceDir
} from './pi-agent'
import { restoreOrStripOverlayEnv } from '../../../../shared/agent-launch/startup/agent-overlay-env'
import { AGENT_HOOK_RUNTIME_ENV_KEYS } from './spawn-env-keys'
import { CLAUDE_HOOK_PLUGIN_DIR_ENV } from '../../../../shared/agent-hook-listener/providers/claude/claude-hook-plugin'
import { getClaudeHookPluginDir } from '../../../claude/hooks/claude-hook-plugin'
import { applyManagedDataAccountEnvironment } from '../../../managed-data-accounts/launch-environment'
import { readSessionShellStartupEnvVarAsync } from '../../../pty/shell-startup/shell-startup-env'
import { applyOpenCodeStatusPluginEnv, captureOpenCodeSourceConfig } from './opencode-config'
import { applyRemoteViewerClipboardEnv } from './remote-viewer-clipboard-env'

/** Warm shell-startup env cache asynchronously so buildPtyHostEnv hits memory instead of sync fs. */
export async function warmPtyHostEnvStartupCache(
  baseEnv: Record<string, string>,
  shellPath?: string
): Promise<void> {
  await Promise.all([
    readSessionShellStartupEnvVarAsync('XDG_CONFIG_HOME', baseEnv, shellPath),
    readSessionShellStartupEnvVarAsync('PI_CODING_AGENT_DIR', baseEnv, shellPath),
    readSessionShellStartupEnvVarAsync('OMP_CODING_AGENT_DIR', baseEnv, shellPath),
    readSessionShellStartupEnvVarAsync('OPENCODE_CONFIG_DIR', baseEnv, shellPath),
    readSessionShellStartupEnvVarAsync('MIMOCODE_CONFIG_DIR', baseEnv, shellPath),
    piTitlebarExtensionService.warmDefaultAgentDirsAsync(baseEnv.PI_CONFIG_DIR)
  ])
}

/** Mutate host-local PTY environment only for local execution; SSH cannot use these loopback endpoints or filesystem paths. */
export function buildPtyHostEnv(
  id: string,
  baseEnv: Record<string, string>,
  opts: BuildPtyHostEnvOptions
): Record<string, string> {
  mergePersistedWindowsPath(baseEnv)
  Object.assign(baseEnv, buildConfiguredProxyEnv(opts.networkProxySettings))

  const openCodeConfig = captureOpenCodeSourceConfig(baseEnv, opts.userDataPath)
  const launchCommandHint = resolveSetupAgentSequenceLaunchCommand(baseEnv, opts.launchCommand)
  applyManagedDataAccountEnvironment(baseEnv, { ...opts, launchCommand: launchCommandHint })
  applyClaudeAgentViewEnv(baseEnv, opts)
  const explicitPiAgentKind = isPiCompatibleAgentType(opts.launchAgent)
    ? opts.launchAgent
    : opts.launchAgent === undefined
      ? detectExplicitPiAgentKindFromCommand(launchCommandHint)
      : null
  const piAgentKind = explicitPiAgentKind ?? 'pi'
  const hasLaunchCommand =
    typeof launchCommandHint === 'string' && launchCommandHint.trim().length > 0

  // Unattended agents must fail instead of waiting on OS credential prompts.
  applyTerminalGitCredentialPromptGuard(baseEnv, {
    launchCommand: launchCommandHint,
    isUnattended: opts.launchAgent !== undefined,
    deferGitConfigGuardToHost: opts.deferGitConfigGuardToDaemon
  })

  const shouldPrepareOmpShadow = piAgentKind === 'omp' || !hasLaunchCommand
  const shouldInstallPiExtensions =
    opts.agentStatusHooksEnabled && isTuiAgentEnabled('pi', opts.disabledTuiAgents)
  const shouldInstallOmpExtensions =
    opts.agentStatusHooksEnabled && isTuiAgentEnabled('omp', opts.disabledTuiAgents)
  const shouldInstallPrimeAgentExtensions =
    opts.agentStatusHooksEnabled && isTuiAgentEnabled('prime-agent', opts.disabledTuiAgents)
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

  const openCodeAgent = applyOpenCodeStatusPluginEnv(
    id,
    baseEnv,
    openCodeConfig,
    opts,
    launchCommandHint
  )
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
  if (opts.agentStatusHooksEnabled && isMimoLaunchCommand(launchCommandHint)) {
    mimoCodeHookService.carryOverLegacyAuth({ ...process.env, ...baseEnv })
    const overlay = mimoCodeHookService.buildPtyEnv(id, mimoSourceConfigDir).MIMOCODE_CONFIG_DIR
    if (overlay && overlay !== mimoSourceConfigDir) {
      baseEnv.MIMOCODE_CONFIG_DIR = overlay
      baseEnv.ORCA_MIMOCODE_CONFIG_DIR = overlay
      if (mimoSourceConfigDir) {
        baseEnv.ORCA_MIMOCODE_SOURCE_CONFIG_DIR = mimoSourceConfigDir
      }
    }
  }

  // Remove inherited hook coordinates before injecting the owning pane's receiver.
  stripInheritedClaudePluginDir(baseEnv, CLAUDE_HOOK_PLUGIN_DIR_ENV)
  for (const key of AGENT_HOOK_RUNTIME_ENV_KEYS) {
    delete baseEnv[key]
  }
  if (opts.agentStatusHooksEnabled) {
    Object.assign(baseEnv, agentHookServer.buildPtyEnv())
    if (opts.isWsl !== true && isTuiAgentEnabled('claude', opts.disabledTuiAgents)) {
      baseEnv[CLAUDE_HOOK_PLUGIN_DIR_ENV] = getClaudeHookPluginDir(opts.userDataPath)
    }
    const wslHookRelay =
      opts.isWsl === true ? (opts.wslHookRelay ?? getLoadedWslHookRelayManager()) : null
    if (opts.isWsl === true && wslHookRelay) {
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
      const claude =
        opts.claudeSubagentNavigationEnabled !== false &&
        isTuiAgentEnabled('claude', opts.disabledTuiAgents)
          ? wslHookRelay.getClaudeAgentView(distro)
          : null
      if (claude) {
        baseEnv.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR = claude.pluginDir
        baseEnv.ORCA_CLAUDE_CONFIG_DIR = claude.configDir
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
  if (opts.agentStatusHooksEnabled) {
    clearPiAgentShadowEnv(baseEnv, 'pi')
    clearPiAgentShadowEnv(baseEnv, 'omp')
    clearPiAgentShadowEnv(baseEnv, 'prime-agent')
    // Bare shells must not create agent homes; use existing Pi/OMP directories or userData for OMP status (#10196).
    if (shouldInstallPiExtensions && piAgentKind === 'pi') {
      const piEnv = piTitlebarExtensionService.buildPtyEnv(id, preexistingPiAgentDir, 'pi', {
        materializeDefaultHome: explicitPiAgentKind === 'pi',
        cliOnPath: opts.agentsOnPath?.has('pi') === true
      })
      Object.assign(baseEnv, piEnv)
      exposePiManagedExtensionEnv(baseEnv, 'pi', piEnv)
    }

    if (shouldInstallOmpExtensions && shouldPrepareOmpShadow) {
      const ompEnv = piTitlebarExtensionService.buildPtyEnv(id, preexistingOmpAgentDir, 'omp', {
        materializeDefaultHome: explicitPiAgentKind === 'omp',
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

    if (shouldInstallPrimeAgentExtensions && piAgentKind === 'prime-agent' && !opts.isWsl) {
      const primeEnv = piTitlebarExtensionService.buildPtyEnv(
        id,
        preexistingPrimeAgentDir,
        'prime-agent',
        { materializeDefaultHome: explicitPiAgentKind === 'prime-agent' }
      )
      Object.assign(baseEnv, primeEnv)
      exposePiManagedExtensionEnv(baseEnv, 'prime-agent', primeEnv)
    }
  } else {
    // Nested PTYs must not inherit another agent's source/overlay state.
    restoreOrStripOverlayEnv(baseEnv, {
      primary: 'PI_CODING_AGENT_DIR',
      overlay: 'ORCA_PI_CODING_AGENT_DIR',
      source: 'ORCA_PI_SOURCE_AGENT_DIR'
    })
    restoreOrStripOverlayEnv(baseEnv, {
      primary: 'PI_CODING_AGENT_DIR',
      overlay: 'ORCA_OMP_CODING_AGENT_DIR',
      source: 'ORCA_OMP_SOURCE_AGENT_DIR'
    })
    if (shouldPrepareOmpShadow) {
      Object.assign(baseEnv, piTitlebarExtensionService.buildFreshOmpEnv())
    }
    delete baseEnv.ORCA_OMP_STATUS_EXTENSION
    delete baseEnv.ORCA_PRIME_AGENT_SOURCE_AGENT_DIR
    delete baseEnv.ORCA_PRIME_AGENT_STATUS_EXTENSION
  }

  const wslHookRelay =
    opts.isWsl && opts.agentStatusHooksEnabled
      ? (opts.wslHookRelay ?? getLoadedWslHookRelayManager())
      : null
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
    baseEnv.CODEX_HOME = opts.selectedCodexHomePath
    // Startup files may re-export CODEX_HOME; wrappers restore this pane's selected runtime home.
    baseEnv.ORCA_CODEX_HOME = opts.selectedCodexHomePath
    const preflightCommand = resolveCodexShellLaunchPreflightCommand({
      hooksEnabled:
        opts.agentStatusHooksEnabled && isTuiAgentEnabled('codex', opts.disabledTuiAgents),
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

  if (!opts.isWsl) {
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
  appendManagedAgentDirsToChildPath(baseEnv)

  if (
    opts.routeBrowserOpensToClient === true &&
    baseEnv.BROWSER === undefined &&
    process.env.BROWSER === undefined
  ) {
    baseEnv.BROWSER = opts.isWsl
      ? getWslCliCommandName(opts.isPackaged)
      : resolveTerminalBrowserCommand(cliLauncher)
  }
  // Browser-relayed and SSH-managed headless hosts both have viewers on another machine.
  applyRemoteViewerClipboardEnv(baseEnv, {
    launchAgent: opts.launchAgent,
    viewerIsRemote: opts.routeBrowserOpensToClient === true
  })

  // Scrub after prepends: sparse daemon env may make them reread unsanitized ambient PATH.
  stripLegacyTerminalShimEnv(baseEnv, process.platform)

  if (!opts.isWsl) {
    ensureOpenCodeStartupPromptForLaunch(baseEnv)
  }
  return baseEnv
}
