import * as claude from './claude-agent-view'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { resolveSetupAgentSequenceLaunchCommand } from '../../../shared/agent-launch/startup/setup-agent-sequencing'
import {
  detectExplicitPiAgentKindFromCommand,
  isPiCompatibleAgentType
} from '../../../shared/agent-launch/catalog/pi-agent-kind'
import { applyTerminalGitCredentialPromptGuard } from '#shared/git/commands/terminal-git-credential-guard'
import { ensureOpenCodeStartupPromptForLaunch } from '../../opencode/startup-prompts/opencode-startup-prompt-installer'
import { mimoCodeHookService } from '../../mimo/hook-service'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { hasPendingOpenCodeHookRefresh } from '../../agent-hooks/installation/agent-hook-launch-state'
import { ensureMuseManagedHooksForConfigHome } from '../../agent-hooks/installation/managed-agent-hook-registry'
import {
  getLoadedWslHookRelayManager,
  loadWslPtyHookRelay
} from '../../agent-hooks/wsl-relay/lazy-wsl-hook-relay'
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
import { buildLaunchProxyEnv } from '../../../shared/network/network-proxy'
import { isTuiAgentEnabled } from '../../../shared/agent-launch/catalog/tui-agent-selection'
import type {
  ptyHookSettings,
  PtyHookSelection
} from '../../agent-hooks/installation/agent-hook-host-settings'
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
import { restoreOrStripOverlayEnv } from '../../../shared/agent-launch/startup/agent-overlay-env'
import { AGENT_HOOK_RUNTIME_ENV_KEYS } from './spawn-env-keys'
import { CLAUDE_HOOK_PLUGIN_DIR_ENV } from '../../../shared/agent-hook-listener/providers/claude/claude-hook-plugin'
import { applyManagedDataAccountEnvironment } from '../../managed-data-accounts/launch-environment'
import {
  applyOpenCodeStatusPluginEnv,
  captureOpenCodeSourceConfig,
  existingOpenCodeOverlay
} from './opencode-config'
import { applyRemoteViewerClipboardEnv } from './remote-viewer-clipboard-env'

function ensureMuseManagedHooksForPty(
  museConfigHome: string | undefined,
  opts: Pick<
    BuildPtyHostEnvOptions & PtyHookSelection,
    'isWsl' | 'agentStatusHooksEnabled' | 'disabledTuiAgents' | 'allowLocalHook' | 'launchAgent'
  >
): void {
  if (
    opts.isWsl ||
    !museConfigHome ||
    !opts.agentStatusHooksEnabled ||
    !isTuiAgentEnabled('muse', opts.disabledTuiAgents) ||
    opts.launchAgent !== 'muse' ||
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

function applyMimoCodeStatusEnv(
  id: string,
  baseEnv: Record<string, string>,
  opts: BuildPtyHostEnvOptions & PtyHookSelection,
  command: string | undefined
): void {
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
  if (
    !opts.isWsl &&
    opts.agentStatusHooksEnabled &&
    (opts.launchAgent === 'mimo-code' || isMimoLaunchCommand(command))
  ) {
    mimoCodeHookService.carryOverLegacyAuth({ ...process.env, ...baseEnv })
    const overlay = opts.allowLocalHook?.('mimo-code')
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
}

export async function preparePtyHookEnv(
  env: Record<string, string>,
  hooks: ReturnType<typeof ptyHookSettings>,
  isWsl: boolean,
  distro: string | null
) {
  const [wslHookRelay, claudePlugins, overlay] = await Promise.all([
    isWsl && hooks.enabled ? loadWslPtyHookRelay(distro, hooks) : null,
    claude.prepareClaudePluginEnv(env, hooks, isWsl),
    isWsl
      ? undefined
      : withTimeout(
          existingOpenCodeOverlay(env, hooks.reuseHook),
          hasPendingOpenCodeHookRefresh() ? 300 : 100,
          undefined
        )
  ])
  return { wslHookRelay, ...claudePlugins, existingOpenCodeOverlay: overlay }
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
  const openCode = captureOpenCodeSourceConfig(baseEnv, opts.userDataPath)
  const command = resolveSetupAgentSequenceLaunchCommand(baseEnv, opts.launchCommand)
  const { museConfigHome } = applyManagedDataAccountEnvironment(baseEnv, {
    ...opts,
    launchCommand: command
  })
  // A command-only pane needs the plugin without inheriting the launch plan's account or Git policy.
  const hookOptions =
    opts.hookAgent && !opts.launchAgent ? { ...opts, launchAgent: opts.hookAgent } : opts
  ensureMuseManagedHooksForPty(museConfigHome, hookOptions)
  const claudeAllowed = allowLocalHook?.('claude')
  const reuseClaude = opts.reuseHook?.('claude')
  const viewOptions =
    claudeAllowed || (reuseClaude && opts.existingClaudeAgentView)
      ? opts
      : { ...opts, agentStatusHooksEnabled: false }
  claude.applyClaudeAgentViewEnv(baseEnv, viewOptions)
  const piAgentKind = isPiCompatibleAgentType(hookOptions.launchAgent)
    ? hookOptions.launchAgent
    : hookOptions.launchAgent === undefined
      ? detectExplicitPiAgentKindFromCommand(command)
      : null
  const hasLaunchCommand = Boolean(command?.trim())
  const reuseOmpStatus = opts.reuseHook?.('omp')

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

  const openCodeAgent = applyOpenCodeStatusPluginEnv(id, baseEnv, openCode, hookOptions)
  applyMimoCodeStatusEnv(id, baseEnv, hookOptions, command)

  // Remove inherited hook coordinates before injecting the owning pane's receiver.
  claude.stripInheritedClaudePluginDir(baseEnv, CLAUDE_HOOK_PLUGIN_DIR_ENV)
  for (const key of AGENT_HOOK_RUNTIME_ENV_KEYS) {
    delete baseEnv[key]
  }
  const wslHookRelay =
    opts.isWsl && opts.agentStatusHooksEnabled
      ? (opts.wslHookRelay ?? getLoadedWslHookRelayManager())
      : null
  if (opts.agentStatusHooksEnabled) {
    Object.assign(baseEnv, agentHookServer.buildPtyEnv())
    if (claudeAllowed || (reuseClaude && opts.existingClaudeHookPlugin)) {
      claude.applyClaudeHookPluginEnv(baseEnv, opts)
    }
    if (wslHookRelay) {
      // Windows loopback is outside WSL's NAT namespace; use the guest relay endpoint.
      const distro = opts.wslDistro ?? null
      void wslHookRelay.ensureForDistro(distro)
      const guestEndpoint = wslHookRelay.getGuestEndpointFilePath(distro)
      if (guestEndpoint) {
        baseEnv.ORCA_AGENT_HOOK_ENDPOINT = guestEndpoint
      }
      if (claudeAllowed || reuseClaude) {
        claude.applyWslClaudeAgentViewEnv(baseEnv, opts, wslHookRelay, distro)
      }
      // OpenCode must load status hooks from its guest-resident overlay.
      const variant =
        openCodeAgent ??
        (['opencode', 'opencode2'] as const).find(
          (agent) => opts.reuseHook?.(agent) && wslHookRelay.getOpenCodeOverlayDir(distro, agent)
        )
      const opencodeOverlayDir = variant
        ? wslHookRelay.getOpenCodeOverlayDir(distro, variant)
        : null
      if (variant && opencodeOverlayDir) {
        baseEnv.ORCA_OPENCODE_AGENT = variant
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
    if (
      piAgentKind === 'pi' &&
      !opts.isWsl &&
      allowLocalHook?.('pi') &&
      isTuiAgentEnabled('pi', disabledTuiAgents)
    ) {
      const piEnv = piTitlebarExtensionService.buildPtyEnv(id, preexistingPiAgentDir, 'pi')
      Object.assign(baseEnv, piEnv)
      exposePiManagedExtensionEnv(baseEnv, 'pi', piEnv)
    }

    if (
      piAgentKind === 'omp' &&
      !opts.isWsl &&
      allowLocalHook?.('omp') &&
      isTuiAgentEnabled('omp', disabledTuiAgents)
    ) {
      const ompEnv = piTitlebarExtensionService.buildPtyEnv(id, preexistingOmpAgentDir, 'omp', {
        configDirName: baseEnv.PI_CONFIG_DIR,
        piAgentDir: preexistingPiAgentDir
      })
      Object.assign(baseEnv, ompEnv)
      exposePiManagedExtensionEnv(baseEnv, 'omp', ompEnv)
    } else if (shouldPrepareOmpShadow) {
      // Keep guarded OMP launches supplied with a fresh config even when its
      // managed status extension is disabled.
      Object.assign(baseEnv, piTitlebarExtensionService.buildFreshOmpEnv())
      if (reuseOmpStatus && opts.existingOmpExtension) {
        baseEnv.ORCA_OMP_STATUS_EXTENSION = opts.existingOmpExtension
      }
    }

    if (
      piAgentKind === 'prime-agent' &&
      !opts.isWsl &&
      isTuiAgentEnabled('prime-agent', disabledTuiAgents) &&
      allowLocalHook?.('prime-agent')
    ) {
      const primeEnv = piTitlebarExtensionService.buildPtyEnv(
        id,
        preexistingPrimeAgentDir,
        'prime-agent'
      )
      Object.assign(baseEnv, primeEnv)
      exposePiManagedExtensionEnv(baseEnv, 'prime-agent', primeEnv)
    }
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
    if (piAgentKind === 'pi' && allowLocalHook?.('pi')) {
      const guestPiDir = wslHookRelay.getGuestAgentPath(distro, 'pi')
      if (guestPiDir) {
        baseEnv.ORCA_PI_SOURCE_AGENT_DIR = guestPiDir
      }
    } else if (reuseOmpStatus || (piAgentKind === 'omp' && allowLocalHook?.('omp'))) {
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
        opts.agentStatusHooksEnabled &&
        isTuiAgentEnabled('codex', disabledTuiAgents) &&
        (allowLocalHook?.('codex') ?? opts.launchAgent === 'codex'),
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
