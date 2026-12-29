import { join } from 'node:path'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import {
  agyDiscoveryFolder,
  agyDiscoveryHomeArgs
} from '../../../antigravity/acp/agy-discovery-home'

/** agy starts every MCP server in its config, even to read usage (#92672), so the check runs in a
 *  home without them. Only for a login in the system keyring: one in a file would need a copy, and
 *  agy could renew that copy and leave the person's own login refused. */
export async function withAntigravityUsageHome<T>(
  userHome: string,
  env: NodeJS.ProcessEnv,
  run: (homeArgs: string[]) => Promise<T>
): Promise<T> {
  // Without a home of its own, agy uses the person's.
  const useOwn = (error: unknown) => {
    console.warn('[antigravity] usage check home:', error)
    return null
  }
  const folder = await agyDiscoveryFolder(getAppEnvironment().getPath('userData')).catch(useOwn)
  const options = { env, userHome, linkSkills: false }
  const args =
    folder &&
    (await agyDiscoveryHomeArgs(folder.path, join(userHome, '.gemini'), options).catch(useOwn))
  try {
    // The main command takes these flags with underscores.
    return await run(args ? ['--gemini_dir', args[1]!, '--app_data_dir', args[3]!] : [])
  } finally {
    await folder?.remove()
  }
}
