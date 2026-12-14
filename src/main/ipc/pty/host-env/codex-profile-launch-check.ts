import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  codexProfileFileName,
  codexProfilesInArgs,
  isCodexProfileName
} from '../../../../shared/agent-launch/startup/codex-profile'
import { tokenizeStartupCommand } from '../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { resolveSetupAgentSequenceLaunchCommand } from '../../../../shared/agent-launch/startup/setup-agent-sequencing'
import { getSystemCodexHomePath } from '../../../codex/configuration/homes/codex-home-paths'

/** Codex runs a missing `--profile` on its default provider, so a launch naming one must find it. */
export async function assertCodexProfileFileForLaunch(args: {
  launchCommand: string | undefined
  /** The CODEX_HOME this launch gets; null keeps the user's own CODEX_HOME or ~/.codex. */
  selectedCodexHomePath: string | null
  env: Record<string, string> | undefined
}): Promise<void> {
  // A setup sequence wraps the agent line; the line it runs afterwards names the profile.
  const command = resolveSetupAgentSequenceLaunchCommand(args.env ?? {}, args.launchCommand)
  const tokens = command
    ? tokenizeStartupCommand(command, process.platform === 'win32' ? 'powershell' : 'posix')
    : null
  // shortcut: a line Orca cannot tokenize names no profile it built; check it once such lines carry one.
  const profiles = new Set(tokens?.ok ? codexProfilesInArgs(tokens.tokens) : [])
  const home = args.selectedCodexHomePath ?? args.env?.CODEX_HOME ?? getSystemCodexHomePath()
  for (const profile of profiles) {
    if (!isCodexProfileName(profile)) {
      throw new Error(
        `Codex profile "${profile}" is not a valid profile name. Orca did not start Codex.`
      )
    }
    const file = join(home, codexProfileFileName(profile))
    // stat follows links, so a profile Orca linked into a managed home counts only while its source exists.
    const isFile = await stat(file).then(
      (entry) => entry.isFile(),
      () => false
    )
    if (!isFile) {
      throw new Error(
        `Codex profile "${profile}" was not found: ${file} is not a file. Orca did not start Codex, because Codex would run on its default provider instead. Add the profile file to that Codex home, or start the tab without the profile.`
      )
    }
  }
}
