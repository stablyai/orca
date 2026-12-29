import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { linkAntigravityFolder } from '../../../antigravity/chat/antigravity-chat-user-skills'
import { syncBoundedUserFile } from '../../../antigravity/orca-home/antigravity-orca-home-config-sync'

/** agy starts every MCP server in its config folder, even to read usage (#92672). Give the check a
 *  config without them; its data folder is a link to the real one, since agy may replace a login's
 *  refresh token on renewal. Reused, never deleted. Empty when it can't be made: agy then runs as is. */
export async function antigravityUsageHomeArgs(
  userHome: string,
  platform: NodeJS.Platform
): Promise<string[]> {
  try {
    const personal = join(userHome, '.gemini')
    const home = join(getAppEnvironment().getPath('userData'), 'agy-usage-home')
    const link = join(home, 'antigravity-cli')
    const target = join(personal, 'antigravity-cli')
    await mkdir(join(home, 'config'), { recursive: true, mode: 0o700 })
    await linkAntigravityFolder(link, target, platform)
    if ((await realpath(link)) !== (await realpath(target))) {
      return []
    }
    // Without this marker agy imports an old MCP list from its data folder.
    await writeFile(join(home, 'config', '.migrated'), '')
    // config.json holds a company gateway.
    await syncBoundedUserFile(
      home,
      'config',
      'config.json',
      join(personal, 'config', 'config.json')
    )
    return ['--gemini_dir', home, '--app_data_dir', 'antigravity-cli']
  } catch (error) {
    console.warn('[antigravity] usage check runs without its own config folder:', error)
    return []
  }
}
