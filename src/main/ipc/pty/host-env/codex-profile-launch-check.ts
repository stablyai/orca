import { isAbsolute, join } from 'node:path'
import type { CodexAccountSelectionTarget } from '../../../../shared/agent-accounts/codex/codex-selection-lane'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import {
  codexCommandArgs,
  codexProfileFileName,
  codexProfileInvalidMessage,
  codexProfilesInArgs,
  isCodexProfileName
} from '../../../../shared/agent-launch/startup/codex-profile'
import {
  resolveStartupShell,
  tokenizeStartupCommand,
  type AgentStartupShell
} from '../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { resolveLocalWindowsAgentStartupShell } from '../../../../shared/shell/launch/windows-terminal-shell'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { resolveEffectiveWindowsTerminalShellAsync } from '../../../pty/shell-startup/git-bash'
import {
  resolveSetupAgentSequenceLaunchCommand,
  SETUP_AGENT_SEQUENCE_CODEX_PROFILE_FILE_ENV,
  SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV
} from '../../../../shared/agent-launch/startup/setup-agent-sequencing'
import { getSystemCodexHomePath } from '../../../codex/configuration/homes/codex-home-paths'
import { assertCodexProfileFile } from '../../../codex/configuration/homes/codex-managed-home-profiles'

/** Codex runs a missing `--profile` on its default provider, so a launch naming one must find it.
 *  Returns the env that makes a setup wrapper check the file again when setup ends. */
export async function assertCodexProfileFileForLaunch(args: {
  launchCommand: string | undefined
  /** The CODEX_HOME this launch gets; null keeps the user's own CODEX_HOME or ~/.codex. */
  selectedCodexHomePath: string | null
  env: Record<string, string> | undefined
  /** The shell the launch line was quoted for; Git Bash on Windows splits words as POSIX. */
  shell: AgentStartupShell
}): Promise<Record<string, string> | undefined> {
  // A setup sequence wraps the agent line; the line it runs afterwards names the profile.
  const command = resolveSetupAgentSequenceLaunchCommand(args.env ?? {}, args.launchCommand)
  const tokens = command ? tokenizeStartupCommand(command, args.shell) : null
  const launchHome = args.selectedCodexHomePath ?? args.env?.CODEX_HOME ?? getSystemCodexHomePath()
  // shortcut: a line Orca cannot tokenize names no profile it built; check it once such lines carry one.
  const checks = new Map<string, string>()
  for (const codex of tokens?.ok ? codexCommandArgs(tokens) : []) {
    // shortcut: an inline CODEX_HOME the shell expands, a relative one, or a Git Bash `/c/...`
    // one is not checked; check it once Orca resolves the spawn's shell paths.
    if (codex.codexHome === null || (codex.codexHome && !isCheckableHome(codex.codexHome))) {
      continue
    }
    for (const profile of codexProfilesInArgs(codex.args)) {
      if (!isCodexProfileName(profile)) {
        throw new Error(codexProfileInvalidMessage(profile))
      }
      const file = join(codex.codexHome ?? launchHome, codexProfileFileName(profile))
      checks.set(file, profile)
    }
  }
  const files: string[] = []
  for (const [file, profile] of checks) {
    files.push(file)
    // A profile Orca linked into a managed home counts only while its source exists.
    await assertCodexProfileFile(profile, file)
  }
  // Setup can run for hours before the agent line, so the wrapper checks again just before it.
  // Codex refuses a second `--profile`, so a launch it accepts names one file at most.
  return files.length === 1 && args.env?.[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]
    ? { [SETUP_AGENT_SEQUENCE_CODEX_PROFILE_FILE_ENV]: files[0] }
    : undefined
}

function isCheckableHome(path: string): boolean {
  return process.platform === 'win32' ? /^[A-Za-z]:[\\/]/.test(path) : isAbsolute(path)
}

export type CodexProfileLaunchHost = {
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
    deps: { getSettings?: () => GlobalSettings | undefined }
  },
  launchCommand: string | undefined,
  selectedCodexHomePath: string | null,
  env: Record<string, string> | undefined
): Promise<Record<string, string> | undefined> {
  // shortcut: a WSL Codex reads its distro's home, which this host does not check yet.
  if (
    args.launchAgent !== 'codex' ||
    args.preAdopted ||
    args.attachOnlyView === true ||
    !args.agentRunsOnThisHost ||
    args.codexSelectionTarget.runtime === 'wsl'
  ) {
    return env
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
    selectedCodexHomePath,
    env,
    shell
  })
  return recheck ? { ...env, ...recheck } : env
}
