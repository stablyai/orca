import { mkdir, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { syncBoundedUserFile } from '../../../antigravity/orca-home/antigravity-orca-home-config-sync'

/** agy starts every MCP server in its config folder, even to read usage (#92672), so the check gets a
 *  config without them. Its data folder stays the real one: agy may replace a login's refresh token
 *  on renewal, which a copy would lose. Empty when that can't be set up: agy then runs as is. */
export async function antigravityUsageHomeArgs(userHome: string): Promise<string[]> {
  try {
    const personal = join(userHome, '.gemini')
    const home = join(getAppEnvironment().getPath('userData'), 'agy-usage-home')
    // agy joins this to --gemini_dir. Never a link: the Windows uninstaller's delete follows those.
    const appData = relative(home, join(personal, 'antigravity-cli'))
    if (isAbsolute(appData)) {
      return []
    }
    await mkdir(join(home, 'config'), { recursive: true, mode: 0o700 })
    // Without this marker agy imports an old MCP list from its data folder.
    await writeFile(join(home, 'config', '.migrated'), '')
    // config.json holds a company gateway.
    await syncBoundedUserFile(
      home,
      'config',
      'config.json',
      join(personal, 'config', 'config.json')
    )
    return ['--gemini_dir', home, '--app_data_dir', appData]
  } catch (error) {
    console.warn('[antigravity] usage check runs without its own config folder:', error)
    return []
  }
}
