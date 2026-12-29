import { constants, copyFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import {
  agyDiscoveryFolder,
  copyBoundedRegularFile
} from '../../../antigravity/acp/agy-discovery-home'
import { ANTIGRAVITY_LOGIN_FILES } from '../../../antigravity/credentials/native-credential-slot'
import { shareAntigravityInstallationId } from '../../../antigravity/orca-home/antigravity-installation-id'

const APP_DATA = 'antigravity-cli'

/** agy starts every MCP server in its config, even to read usage (#92672), so the check runs in a
 *  home without them. Only for a login in the system keyring: one in a file would need a copy, and
 *  agy could renew that copy and leave the person's own login refused. */
export async function withAntigravityUsageHome<T>(
  userHome: string,
  run: (homeArgs: string[]) => Promise<T>
): Promise<T> {
  // Without a home of its own, agy uses the person's.
  const useOwn = (error: unknown) => {
    console.warn('[antigravity] usage check home:', error)
    return null
  }
  const folder = await agyDiscoveryFolder(getAppEnvironment().getPath('userData')).catch(useOwn)
  if (!folder) {
    return run([])
  }
  const personal = join(userHome, '.gemini')
  try {
    const args = await prepareHome(folder.path, personal).catch(useOwn)
    return await run(args ?? [])
  } finally {
    await keepMovedLogin(join(folder.path, APP_DATA), join(personal, APP_DATA))
    await folder.remove()
  }
}

/** When the keyring refuses a renewed login, agy deletes it there and saves it to a file in the
 *  home it runs in. Puts that file where the person's agy looks, never over one they have. */
async function keepMovedLogin(from: string, to: string): Promise<void> {
  for (const name of ANTIGRAVITY_LOGIN_FILES) {
    await copyFile(join(from, name), join(to, name), constants.COPYFILE_EXCL).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT' && error.code !== 'EEXIST') {
          console.warn('[antigravity] login agy moved during the usage check not kept:', error)
        }
      }
    )
  }
}

async function prepareHome(home: string, personal: string): Promise<string[]> {
  await mkdir(join(home, APP_DATA), { mode: 0o700 })
  await mkdir(join(home, 'config'), { mode: 0o700 })
  // The company gateway and the settings; never the MCP list or a login file.
  for (const path of [join('config', 'config.json'), join(APP_DATA, 'settings.json')]) {
    await copyBoundedRegularFile(join(personal, path), join(home, path))
  }
  await shareAntigravityInstallationId(join(personal, APP_DATA), join(home, APP_DATA))
  // The main command takes these flags with underscores.
  return ['--gemini_dir', home, '--app_data_dir', APP_DATA]
}
