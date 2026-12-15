import { join } from 'node:path'
import type { CodexAccountSelectionTarget } from '../../../../shared/agent-accounts/codex/codex-selection-lane'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import {
  codexCommandArgs,
  codexProfileFileName,
  codexProfileInvalidMessage,
  codexProfilesInArgs,
  isCodexProfileName
} from '../../../../shared/agent-launch/startup/codex-profile'
import { tokenizeStartupCommand } from '../../../../shared/agent-launch/startup/tui-agent-startup-shell'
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
}): Promise<Record<string, string> | undefined> {
  // A setup sequence wraps the agent line; the line it runs afterwards names the profile.
  const command = resolveSetupAgentSequenceLaunchCommand(args.env ?? {}, args.launchCommand)
  const tokens = command
    ? tokenizeStartupCommand(command, process.platform === 'win32' ? 'powershell' : 'posix')
    : null
  // shortcut: a line Orca cannot tokenize names no profile it built; check it once such lines carry one.
  const profiles = new Set(tokens?.ok ? codexCommandArgs(tokens).flatMap(codexProfilesInArgs) : [])
  const home = args.selectedCodexHomePath ?? args.env?.CODEX_HOME ?? getSystemCodexHomePath()
  const files: string[] = []
  for (const profile of profiles) {
    if (!isCodexProfileName(profile)) {
      throw new Error(codexProfileInvalidMessage(profile))
    }
    const file = join(home, codexProfileFileName(profile))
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
    codexSelectionTarget: CodexAccountSelectionTarget
  },
  launchCommand: string | undefined,
  selectedCodexHomePath: string | null,
  env: Record<string, string> | undefined
): Promise<Record<string, string> | undefined> {
  // shortcut: a WSL Codex reads its distro's home, which this host does not check yet.
  if (
    args.launchAgent !== 'codex' ||
    args.preAdopted ||
    !args.agentRunsOnThisHost ||
    args.codexSelectionTarget.runtime === 'wsl'
  ) {
    return env
  }
  const recheck = await assertCodexProfileFileForLaunch({
    launchCommand,
    selectedCodexHomePath,
    env
  })
  return recheck ? { ...env, ...recheck } : env
}
