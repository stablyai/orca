import { readlink, rename, rm, stat, symlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { ensureDirectory } from '../../../filesystem/ensure-directory'
import { lstatIfPresent, removeDirectoryLink } from '../../../filesystem/merged-directory-link'
import { getSystemCodexHomePath } from './codex-home-paths'
import {
  CODEX_SANDBOX_SECRETS,
  hideCodexSandboxPasswords,
  requestsElevatedSandbox
} from './codex-windows-sandbox-read-grant'

let queue: Promise<void> = Promise.resolve()

/**
 * Each Codex setup resets the passwords of the PC's two sandbox accounts but saves them only in its
 * own home, so homes lock each other out and Windows asks for an administrator again (#15778).
 * Links the home's setup folders to those of ~/.codex; a home that can't be linked stays private.
 */
export async function shareCodexSandboxSetup(codexHome: string): Promise<void> {
  if (process.platform !== 'win32' || !(await requestsElevatedSandbox(codexHome))) {
    return
  }
  queue = queue
    .then(() => linkSetupFolders(codexHome, getSystemCodexHomePath()))
    .catch((error) => console.warn('[codex] sandbox setup stays private', codexHome, error))
  return queue
}

async function linkSetupFolders(codexHome: string, systemHome: string): Promise<void> {
  const secrets = join(systemHome, CODEX_SANDBOX_SECRETS)
  await ensureDirectory(secrets)
  if (!(await hideCodexSandboxPasswords(secrets))) {
    throw new Error(`sandboxed commands could read ${secrets}`)
  }
  // Passwords first: sharing them alone already ends the resets.
  await linkFolder(codexHome, CODEX_SANDBOX_SECRETS, secrets)
  await ensureDirectory(join(systemHome, '.sandbox'))
  await linkFolder(codexHome, '.sandbox', join(systemHome, '.sandbox'))
}

async function linkFolder(codexHome: string, name: string, target: string): Promise<void> {
  const folder = join(codexHome, name)
  const current = await lstatIfPresent(folder)
  if (current?.isSymbolicLink()) {
    await dropUnreadableLink(folder, target)
    return
  }
  // `.orca` names are never shared as history.
  const old = join(codexHome, `.orca-old${name}`)
  await rm(old, { recursive: true, force: true })
  if (current) {
    await rename(folder, old)
  }
  try {
    await symlink(target, folder, 'junction')
    await dropUnreadableLink(folder, target)
  } catch (error) {
    if (current) {
      await rename(old, folder)
    }
    throw error
  }
  // The old password is stale by now or after the next setup; a log still open is left behind.
  await rm(old, { recursive: true, force: true }).catch(() => {})
}

/** Windows refuses to follow links in some sessions (error 448); Codex could not run on one. */
async function dropUnreadableLink(link: string, target: string): Promise<void> {
  try {
    await stat(link)
  } catch (error) {
    // A link the user made to somewhere else stays.
    if (!isDefinitiveAbsence(error) && resolve(await readlink(link)) === resolve(target)) {
      await removeDirectoryLink(link)
    }
    throw error
  }
}
