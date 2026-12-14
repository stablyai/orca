import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  codexProfileFileName,
  codexProfileInArgs,
  isCodexProfileName
} from '../../../../shared/agent-launch/startup/codex-profile'
import { tokenizeStartupCommand } from '../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { getSystemCodexHomePath } from '../../../codex/configuration/homes/codex-home-paths'

/** Codex runs a missing `--profile` on its default provider, so a launch naming one must find it. */
export async function assertCodexProfileFileForLaunch(args: {
  launchCommand: string | undefined
  /** The CODEX_HOME this launch gets; null keeps the user's own CODEX_HOME or ~/.codex. */
  selectedCodexHomePath: string | null
  env: Record<string, string> | undefined
}): Promise<void> {
  const tokens = args.launchCommand
    ? tokenizeStartupCommand(
        args.launchCommand,
        process.platform === 'win32' ? 'powershell' : 'posix'
      )
    : null
  // shortcut: a line Orca cannot tokenize names no profile it built; check it once such lines carry one.
  const profile = tokens?.ok ? codexProfileInArgs(tokens.tokens) : undefined
  if (profile === undefined) {
    return
  }
  if (!isCodexProfileName(profile)) {
    throw new Error(
      `Codex profile "${profile}" is not a valid profile name. Orca did not start Codex.`
    )
  }
  const home = args.selectedCodexHomePath ?? args.env?.CODEX_HOME ?? getSystemCodexHomePath()
  const file = join(home, codexProfileFileName(profile))
  // stat follows links, so a profile Orca linked into a managed home counts only while its source exists.
  if (
    !(await stat(file).then(
      (entry) => entry.isFile(),
      () => false
    ))
  ) {
    throw new Error(
      `Codex profile "${profile}" was not found: ${file} is not a file. Orca did not start Codex, because Codex would run on its default provider instead. Add the profile file to that Codex home, or start the tab without the profile.`
    )
  }
}
