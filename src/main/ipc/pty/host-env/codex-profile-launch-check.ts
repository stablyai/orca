import {
  CODEX_PROFILE_LAUNCH_FINGERPRINT_ENV,
  verifyCodexProfileFork
} from './codex-profile-fork-check'
import { isAbsolute, join, resolve } from 'node:path'
import { msysDrivePathToWindows } from '../../../../shared/file-access/cross-platform-path'
import type { CodexAccountSelectionTarget } from '../../../../shared/agent-accounts/codex/codex-selection-lane'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import {
  CODEX_PROFILE_HOME_BINDING_ENV,
  codexCommandArgs,
  codexProfileFileName,
  codexProfileInvalidMessage,
  codexProfilesInArgs,
  isCodexProfileName
} from '../../../../shared/agent-launch/startup/codex-profile'
import { verifyWslCodexProfileLaunch } from './codex-profile-wsl-check'
import {
  resolveStartupShell,
  type AgentStartupShell
} from '../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { resolveLocalWindowsAgentStartupShell } from '../../../../shared/shell/launch/windows-terminal-shell'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { resolveEffectiveWindowsTerminalShellAsync } from '../../../pty/shell-startup/git-bash'
import {
  resolveSetupAgentSequenceLaunchCommand,
  SETUP_AGENT_SEQUENCE_CODEX_PROFILE_FILE_ENV,
  SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV,
  matchesSetupAgentGate,
  isPosixSetupAgentSequenceLaunchCommand
} from '../../../../shared/agent-launch/startup/setup-agent-sequencing'
import { codexProfileHomeBinding } from '../../../codex/configuration/homes/codex-profile-home-binding'
import { normalizeCodexRuntimeSelection } from '../../../codex-accounts/account-management/runtime-selection'
import { getSystemCodexHomePath } from '../../../codex/configuration/homes/codex-home-paths'
import {
  assertCodexProfileFile,
  copiedCodexProfileSource
} from '../../../codex/configuration/homes/codex-managed-home-profiles'
import { getLocalOrcaCodexHomeEnvKeysToDelete } from './codex-home'

/** Codex runs a missing `--profile` on its default provider, so a launch naming one must find it.
 *  Returns the env that makes a setup wrapper check the file again when setup ends. */
export async function assertCodexProfileFileForLaunch(args: {
  isDaemonHostSpawn?: boolean
  envToDelete?: readonly string[]
  launchCommand: string | undefined
  /** The CODEX_HOME this launch gets; null keeps the user's own CODEX_HOME or ~/.codex. */
  selectedCodexHomePath: string | null
  accountId?: string | null
  env: Record<string, string> | undefined
  /** The shell the launch line was quoted for; Git Bash on Windows splits words as POSIX. */
  shell: AgentStartupShell
  /** The launch's working directory, which a relative inline CODEX_HOME resolves against. */
  cwd: string | undefined
}): Promise<Record<string, string> | undefined> {
  // A setup sequence wraps the agent line; the line it runs afterwards names the profile.
  const command = resolveSetupAgentSequenceLaunchCommand(args.env ?? {}, args.launchCommand)
  const removeHome = args.envToDelete?.includes('CODEX_HOME')
  const launchHome = removeHome
    ? undefined
    : (args.selectedCodexHomePath ??
      (getLocalOrcaCodexHomeEnvKeysToDelete(args.env ?? {}).includes('CODEX_HOME')
        ? undefined
        : (args.env?.CODEX_HOME ?? process.env.CODEX_HOME)))
  if (
    isPosixSetupAgentSequenceLaunchCommand(args.launchCommand) &&
    !args.env?.[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]?.trim()
  ) {
    throw new Error('Orca cannot verify the Codex profile after setup without the startup command.')
  }
  const binding = args.env?.[CODEX_PROFILE_HOME_BINDING_ENV]
  const sequenced = !!args.env?.[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]?.trim()
  const checks = new Map<string, string>()
  for (const line of new Set([command, args.launchCommand])) {
    if (!line) {
      continue
    }
    const shell =
      sequenced && line === command
        ? isPosixSetupAgentSequenceLaunchCommand(args.launchCommand)
          ? 'posix'
          : 'powershell'
        : args.shell
    for (const codex of codexCommandArgs(line, shell, launchHome)) {
      const profiles = codexProfilesInArgs(codex.args)
      if (!profiles.length) {
        continue
      }
      const invalid = profiles.find((profile) => !isCodexProfileName(profile))
      if (invalid !== undefined) {
        throw new Error(codexProfileInvalidMessage(invalid))
      }
      const home = inlineCodexHome(
        codex.codexHome === undefined ? '' : codex.codexHome,
        shell,
        codex.cwdChanged ? undefined : args.cwd,
        codex.home === undefined ? args.env?.HOME : codex.home
      )
      if (home === null) {
        throw new Error(
          'Orca cannot verify the Codex profile because the shell determines its home. Set CODEX_HOME to an absolute path or run Codex directly.'
        )
      }
      if (binding !== undefined && binding !== codexProfileHomeBinding(home, args.accountId)) {
        throw new Error('The Codex account changed. Choose the profile again before launching.')
      }
      for (const profile of profiles) {
        checks.set(join(home, codexProfileFileName(profile)), profile)
      }
    }
  }
  if (binding !== undefined && !checks.size) {
    throw new Error('Orca could not verify the selected Codex profile. Choose the profile again.')
  }
  await verifyCodexProfileFork(args.env, checks, sequenced)
  if (!checks.size) {
    return undefined
  }
  if (args.envToDelete?.some((key) => /^(?:HOME|USERPROFILE|ORCA_SEQUENCED_.*)$/i.test(key))) {
    throw new Error(
      'Orca cannot verify a Codex profile when its launch environment is being removed.'
    )
  }
  if (sequenced && !matchesSetupAgentGate(args.env!, args.launchCommand)) {
    throw new Error(
      'Orca cannot verify the Codex profile after setup. Restart setup with the current Orca version.'
    )
  }
  const recheck: Record<string, string> = {}
  let index = 0
  for (const [file, profile] of checks) {
    // Setup can supply the profile. Only defer to a wrapper that performs the final check.
    if (!sequenced) {
      await assertCodexProfileFile(profile, file)
    }
    const source = await copiedCodexProfileSource(file)
    recheck[`${SETUP_AGENT_SEQUENCE_CODEX_PROFILE_FILE_ENV}_${index}`] = file
    recheck[`${SETUP_AGENT_SEQUENCE_CODEX_PROFILE_FILE_ENV}_SOURCE_${index}`] = source ?? ''
    index++
  }
  if (args.isDaemonHostSpawn && !args.selectedCodexHomePath && !removeHome) {
    // Pin the checked home even if the persistent daemon inherited a different overlay.
    return {
      ...(sequenced ? recheck : {}),
      CODEX_HOME: launchHome ?? '',
      ORCA_VERIFIED_CODEX_HOME: '1'
    }
  }
  return sequenced ? recheck : undefined
}

/** The home an inline `CODEX_HOME=` gives Codex, or null when this host cannot know it. */
function inlineCodexHome(
  value: string | null,
  shell: AgentStartupShell,
  cwd: string | undefined,
  userHome: string | null | undefined
): string | null {
  // Codex ignores an empty CODEX_HOME and reads ~/.codex.
  if (value === '') {
    if (userHome === undefined || process.platform === 'win32') {
      return getSystemCodexHomePath()
    }
    value = userHome ? join(userHome, '.codex') : null
  }
  if (value && process.platform === 'win32' && shell === 'posix') {
    value = msysDrivePathToWindows(value)
  }
  if (value === null || (process.platform === 'win32' && /^[\\/](?![\\/])/.test(value))) {
    return null
  }
  if (isAbsolute(value)) {
    return value
  }
  return cwd ? resolve(cwd, value) : null
}

export type CodexProfileLaunchHost = {
  isDaemonHostSpawn?: boolean
  envToDelete?: readonly string[]
  /** False when the agent runs on an SSH host, whose Codex home this host cannot check. */
  agentRunsOnThisHost: boolean
}

/** The env a launch spawns with: a Codex launch that names a profile must find its file here,
 *  and a setup wrapper gets the file to check again. */
export async function codexProfileLaunchEnv(
  args: CodexProfileLaunchHost & {
    launchAgent: TuiAgent | undefined
    preAdopted: boolean
    /** Attach-only views never start a new process. */
    attachOnlyView?: boolean
    codexSelectionTarget: CodexAccountSelectionTarget
    shellOverride: string | undefined
    cwd: string | undefined
    deps: { getSettings?: () => GlobalSettings | undefined }
  },
  launchCommand: string | undefined,
  selectedCodexHomePath: string | null,
  env: Record<string, string> | undefined,
  resumeHomeSelected = false
): Promise<Record<string, string> | undefined> {
  if (args.launchAgent !== 'codex' || args.preAdopted || args.attachOnlyView) {
    return env
  }
  if (!args.agentRunsOnThisHost) {
    const command = resolveSetupAgentSequenceLaunchCommand(env ?? {}, launchCommand)
    if (
      (isPosixSetupAgentSequenceLaunchCommand(launchCommand) &&
        !env?.[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]?.trim()) ||
      env?.[CODEX_PROFILE_HOME_BINDING_ENV] !== undefined ||
      env?.[CODEX_PROFILE_LAUNCH_FINGERPRINT_ENV] !== undefined ||
      (command &&
        codexCommandArgs(command, 'posix').some(
          (codex) => codexProfilesInArgs(codex.args).length > 0
        ))
    ) {
      throw new Error(
        'Orca cannot verify the Codex profile on this SSH host. A missing profile could use the default provider. Start without a profile or run Codex directly on that host.'
      )
    }
    return env
  }
  if (args.codexSelectionTarget.runtime === 'wsl') {
    return verifyWslCodexProfileLaunch({
      target: args.codexSelectionTarget,
      launchCommand,
      selectedCodexHomePath,
      env
    })
  }
  // The same shell choice the spawn quotes its launch line for (spawn-options-assembly.ts).
  const windowsShell =
    process.platform === 'win32'
      ? await resolveEffectiveWindowsTerminalShellAsync(
          args.shellOverride ?? args.deps.getSettings?.()?.terminalWindowsShell
        )
      : undefined
  const shell = resolveStartupShell(
    process.platform,
    resolveLocalWindowsAgentStartupShell({
      platform: process.platform,
      isRemote: false,
      terminalWindowsShell: windowsShell
    })
  )
  const recheck = await assertCodexProfileFileForLaunch({
    launchCommand,
    isDaemonHostSpawn: args.isDaemonHostSpawn,
    envToDelete: resumeHomeSelected
      ? args.envToDelete?.filter((key) => key !== 'CODEX_HOME' && key !== 'ORCA_CODEX_HOME')
      : args.envToDelete,
    selectedCodexHomePath,
    accountId: normalizeCodexRuntimeSelection(args.deps.getSettings?.() ?? {}).host,
    env,
    shell,
    cwd: args.cwd
  })
  if (
    env &&
    (env[CODEX_PROFILE_HOME_BINDING_ENV] !== undefined ||
      env[CODEX_PROFILE_LAUNCH_FINGERPRINT_ENV] !== undefined)
  ) {
    const {
      [CODEX_PROFILE_HOME_BINDING_ENV]: _binding,
      [CODEX_PROFILE_LAUNCH_FINGERPRINT_ENV]: _fingerprint,
      ...clean
    } = env
    return { ...clean, ...recheck }
  }
  return recheck ? { ...env, ...recheck } : env
}
