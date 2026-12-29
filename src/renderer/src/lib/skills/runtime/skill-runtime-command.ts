// COMPAT(wsl-bridge): removed when WSL runs as an orcad host.
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { deriveGlobalWindowsRuntimeDefaultFromLegacySettings } from '../../../../../shared/execution-host/project-runtime-legacy-migration'
import { normalizeGlobalWindowsRuntimeDefault } from '../../../../../shared/execution-host/project-runtime-preference'
import {
  quotePowerShellLiteral,
  quotePowerShellNativeArgument
} from '../../../../../shared/shell/launch/powershell-native-argument'
import { buildWslLoginShellCommand } from '../../../../../shared/shell/wsl/wsl-login-shell-command'
import { isWslShellName } from '../../../../../shared/shell/launch/local-windows-terminal-runtime'
import {
  resolveAvailableWindowsTerminalShell,
  resolveWindowsShellStartupFamily
} from '../../../../../shared/shell/launch/windows-terminal-shell'
import { readLocalGitBashAvailability } from '@/runtime/hosts/capabilities/local-git-bash-availability'
import { useAppStore } from '@/store/index'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

export type LocalAgentRuntime = {
  runtime: 'host' | 'wsl'
  wslDistro?: string | null
  label: string
}

const LOCAL_HOST_AGENT_RUNTIME: LocalAgentRuntime = {
  runtime: 'host',
  label: ''
}

export function getHostRuntimeLabel(t: Translate = translate): string {
  return navigator.userAgent.includes('Windows')
    ? 'Windows'
    : t('settings.browser.clientHostedRemote.optionDevice', 'This device')
}

export function getSelectedAgentRuntime(
  settings: GlobalSettings,
  wslSupportedPlatform: boolean,
  wslAvailable: boolean,
  wslCapabilitiesLoading: boolean,
  t: Translate = translate
): LocalAgentRuntime {
  const defaultRuntime = normalizeGlobalWindowsRuntimeDefault(
    settings.localWindowsRuntimeDefault ??
      deriveGlobalWindowsRuntimeDefaultFromLegacySettings(settings, {
        wslAvailable: wslCapabilitiesLoading ? undefined : wslAvailable
      }).defaultRuntime
  )
  if (wslSupportedPlatform && defaultRuntime.kind === 'wsl') {
    const selectedDistro = defaultRuntime.distro?.trim() || null
    return {
      runtime: 'wsl',
      wslDistro: selectedDistro,
      label: selectedDistro
        ? `WSL ${selectedDistro}`
        : t('auto.components.settings.CliSkillRuntimeSetup.c47127f222', 'WSL default')
    }
  }
  return { runtime: 'host', label: getHostRuntimeLabel(t) }
}

function encodeWslLoginShellScript(command: string): string {
  const bytes = new TextEncoder().encode(buildWslLoginShellCommand(command))
  let binary = ''
  for (const byte of bytes) {
    binary += String.fromCharCode(byte)
  }
  return btoa(binary)
}

const NPX_SKILLS_ADD_COMMAND = /^npx\s+skills(?:@[\w.-]+)?\s+add\b/i

export function buildSkillCommandForRuntime(
  command: string,
  runtime?: LocalAgentRuntime,
  currentPlatform = getSkillCommandPlatform()
): string {
  const resolvedRuntime = runtime ?? LOCAL_HOST_AGENT_RUNTIME
  if (resolvedRuntime.runtime === 'wsl') {
    return forceEnglishGitMessages(command)
  }
  if (currentPlatform === 'win32') {
    return wrapWindowsSkillCommandWithNpxPrerequisite(command, currentPlatform, 'copied-command')
  }
  // A focused remote runtime may be a Windows host where `env` does not exist.
  return isRemoteRuntimeEnvironmentFocused() ? command : forceEnglishGitMessages(command)
}

/** skills@1.7.2 falls back to fetching a pinned commit only on English git errors (#28914); `env` also works in fish/csh. */
function forceEnglishGitMessages(command: string): string {
  const trimmedCommand = command.trim()
  return NPX_SKILLS_ADD_COMMAND.test(trimmedCommand) ? `env LC_ALL=C ${trimmedCommand}` : command
}

type SkillCommandTarget = 'copied-command' | 'orca-setup-terminal'

/** Adapt clipboard commands for setup terminals: Windows may need npx preflight; WSL wrappers must become native bash for daemon-forced wsl.exe. */
export function buildSkillSetupTerminalCommand(
  copiedCommand: string,
  effectiveShell: string | undefined,
  runtime?: LocalAgentRuntime,
  currentPlatform = getSkillCommandPlatform()
): string {
  // The created tab’s shell wins when project runtime overrides the requested shell.
  const wslNative = isWslShellName(effectiveShell)
    ? decodeWslSetupTerminalCommand(copiedCommand)
    : null
  if (wslNative) {
    return wslNative
  }
  if (!isSetupTerminalForcedToPowerShell(effectiveShell)) {
    return copiedCommand
  }
  if (runtime?.runtime === 'wsl' && currentPlatform === 'win32') {
    return buildPowerShellWslSkillCommand(copiedCommand, runtime)
  }
  return wrapWindowsSkillCommandWithNpxPrerequisite(
    copiedCommand,
    currentPlatform,
    'orca-setup-terminal'
  )
}

function buildPowerShellWslSkillCommand(command: string, runtime: LocalAgentRuntime): string {
  const distroArg = runtime.wslDistro?.trim()
    ? ` -d ${quotePowerShellLiteral(runtime.wslDistro.trim())}`
    : ''
  // Encode across Windows argv without losing the configured login-shell PATH.
  const encodedScript = encodeWslLoginShellScript(command)
  const visibleCommand = command.replace(/[\r\n]+/g, ' ')
  // Command substitution avoids PowerShell backtick-escaping collisions (#14292/#14785) and preserves stdin that piping into sh would consume.
  const shellScript = `sh -c "$(printf %s ${encodedScript} | base64 -d)"`
  // Use --exec because -- expands guest-bound variable references in wsl.exe.
  const wslCommand = `wsl.exe${distroArg} --exec sh -c ${quotePowerShellNativeArgument(shellScript)}`
  return `& { $PSNativeCommandArgumentPassing = 'Legacy'; ${wslCommand} } # Runs: ${visibleCommand}`
}

function decodeWslSetupTerminalCommand(command: string): string | null {
  if (
    !command.startsWith("& { $PSNativeCommandArgumentPassing = 'Legacy'; wsl.exe") ||
    !command.includes(' } # Runs: ')
  ) {
    return null
  }

  // Decode persisted wrappers from before both the --exec and pipe changes.
  const encoded =
    /(?:--|--exec) sh -c '(?:eval \\"`|sh -c \\"\$\()?printf %s ([A-Za-z0-9+/=]+) \| base64 -d/.exec(
      command
    )?.[1]
  if (!encoded) {
    return null
  }

  try {
    const binary = atob(encoded)
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0))
    return new TextDecoder().decode(bytes)
  } catch {
    return null
  }
}

function isSetupTerminalForcedToPowerShell(terminalShellOverride: string | undefined): boolean {
  const trimmedOverride = terminalShellOverride?.trim()
  return (
    Boolean(trimmedOverride) && resolveWindowsShellStartupFamily(trimmedOverride) === 'powershell'
  )
}

function wrapWindowsSkillCommandWithNpxPrerequisite(
  command: string,
  currentPlatform: NodeJS.Platform,
  target: SkillCommandTarget
): string {
  const trimmedCommand = command.trim()
  if (
    currentPlatform !== 'win32' ||
    // Never send Windows-client cmd.exe setup commands to a focused remote runtime.
    isRemoteRuntimeEnvironmentFocused() ||
    // MSYS rewrites cmd.exe switches as paths; keep copied commands out of that boundary for POSIX-family shells.
    (target === 'copied-command' && isPosixFamilyWindowsShellConfigured()) ||
    !NPX_SKILLS_ADD_COMMAND.test(trimmedCommand)
  ) {
    return command
  }

  const missingNpxGuidance =
    'echo ERROR: npx was not found. Install Node.js LTS from https://nodejs.org/ to get npx. & echo Then close this terminal and start skill setup again - a new terminal picks up the updated PATH. & exit /b 1'
  // cmd.exe provides a common PowerShell/Command Prompt boundary and PATHEXT resolution for npx shims.
  return `cmd.exe /d /s /c "where.exe npx >nul 2>nul & if errorlevel 1 (${missingNpxGuidance}) else (${trimmedCommand})"`
}

function isPosixFamilyWindowsShellConfigured(): boolean {
  const shell = resolveAvailableWindowsTerminalShell(
    useAppStore.getState().settings?.terminalWindowsShell,
    readLocalGitBashAvailability()
  )
  return ['posix', 'unix'].includes(resolveWindowsShellStartupFamily(shell))
}

function isRemoteRuntimeEnvironmentFocused(): boolean {
  // Callers track focused ID, not environment count; conservatively skip to avoid sending cmd.exe to remote shells.
  return Boolean(useAppStore.getState().settings?.activeRuntimeEnvironmentId?.trim())
}

export function getSkillCommandPlatform(): NodeJS.Platform {
  const platform =
    typeof window === 'undefined' ? undefined : window.api?.platform?.get?.()?.platform
  if (platform) {
    return platform
  }

  const userAgent = typeof navigator === 'undefined' ? '' : navigator.userAgent
  if (userAgent.includes('Windows')) {
    return 'win32'
  }
  if (userAgent.includes('Mac')) {
    return 'darwin'
  }
  return 'linux'
}

export function getSkillDiscoveryTargetForRuntime(
  runtime: LocalAgentRuntime
): { runtime: 'wsl'; wslDistro?: string | null } | undefined {
  return runtime.runtime === 'wsl'
    ? { runtime: 'wsl', wslDistro: runtime.wslDistro ?? null }
    : undefined
}
