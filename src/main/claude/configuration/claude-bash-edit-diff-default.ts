import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { blockedWslDistroForPath } from '../../wsl/filesystem/wsl-unc-access-gate'
import { claudeManagedSettingsFile } from './claude-managed-settings-file'

const BASH_EDIT_DIFF_ENV = 'CLAUDE_CODE_BASH_EDIT_DIFF'
const BASH_EDIT_DIFF_OPT_IN = /"bashEditDiffEnabled"\s*:\s*true/

/** Claude's Bash diff lists every file changed meanwhile, other sessions' edits included, so it is
 *  off unless chosen. The env var overrides `bashEditDiffEnabled`, so an opt-in there is checked. */
export async function claudeBashEditDiffDefaultEnv(
  env: NodeJS.ProcessEnv,
  configDir: string | undefined
): Promise<Record<string, string>> {
  const chosen = Object.keys(env).some((key) => key.toUpperCase() === BASH_EDIT_DIFF_ENV)
  if (chosen || !configDir || (await blockedWslDistroForPath(configDir))) {
    return {}
  }
  const settings = await Promise.all(
    [join(configDir, 'settings.json'), claudeManagedSettingsFile()].map((file) =>
      readFile(file, 'utf8').catch(() => '')
    )
  )
  return settings.some((text) => BASH_EDIT_DIFF_OPT_IN.test(text))
    ? {}
    : { [BASH_EDIT_DIFF_ENV]: '0' }
}
