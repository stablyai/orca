import { constants } from 'node:fs'
import { copyFile, rm, stat, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { renameFileWithWindowsRetryAsync } from '#shared/file-write/windows-retry-file-operations'
import {
  ACCESS_DENIED_ACE_TYPE,
  hardenedDaclSddl
} from '#shared/secure-storage/windows-secure-dacl'
import {
  loadWindowsSecurityAsync,
  type WindowsSecurity
} from '#shared/secure-storage/windows-security-addon'
import { ensureDirectory } from '../../../filesystem/ensure-directory'
import {
  junctionRefusal,
  lstatIfPresent,
  removeDirectoryLink
} from '../../../filesystem/merged-directory-link'
import {
  isSameDirectory,
  markHomeLinked
} from '../../history/shared-store/codex-account-history-fastpath'
import { getSystemCodexHomePath } from './codex-home-paths'
import { LAUNCH_WAIT_MS, requestsElevatedSandbox } from './codex-windows-sandbox-read-grant'

const SECRETS = '.sandbox-secrets'
// Passwords first: sharing them alone already ends the resets.
const SETUP_FILES = [
  [SECRETS, 'sandbox_users.json'],
  ['.sandbox', 'setup_marker.json']
] as const

let queue: Promise<void> = Promise.resolve()

export const whenCodexSandboxSetupPassEnds = (): Promise<void> => queue

/**
 * A Codex setup resets the passwords of the PC's two sandbox accounts but saves them in its own home
 * only, so homes lock each other out (#15778). Shares the first finished setup through ~/.codex.
 */
export async function shareCodexSandboxSetup(codexHome: string, link = true): Promise<void> {
  if (process.platform !== 'win32' || !(await requestsElevatedSandbox(codexHome))) {
    return
  }
  queue = queue
    .then(() => shareSetup(codexHome, getSystemCodexHomePath(), link))
    .catch((error) => console.warn('[codex] sandbox setup stays private', codexHome, error))
  await Promise.race([queue, delay(LAUNCH_WAIT_MS, undefined, { ref: false })])
}

async function hasSetup(home: string): Promise<boolean> {
  const files = SETUP_FILES.map((path) => stat(join(home, ...path)))
  return (await Promise.allSettled(files)).every(({ status }) => status === 'fulfilled')
}

async function shareSetup(home: string, systemHome: string, link: boolean): Promise<void> {
  const shared = await hasSetup(systemHome)
  if ((!shared && !(await hasSetup(home))) || (await isSameDirectory(home, systemHome))) {
    return
  }
  await Promise.all(SETUP_FILES.map(([name]) => ensureDirectory(join(systemHome, name))))
  const security = await loadWindowsSecurityAsync()
  if ('error' in security) {
    throw new Error(security.error)
  }
  await denySandboxedReads(security, join(systemHome, SECRETS), join(home, SECRETS))
  for (const path of shared ? [] : SETUP_FILES) {
    const copy = join(systemHome, ...path)
    if (!(await lstatIfPresent(copy))) {
      await copyFile(join(home, ...path), copy, constants.COPYFILE_EXCL)
      // As Codex does for its marker, so a sandboxed command can't change it.
      await security.addon.setDaclSddlAsync(copy, hardenedDaclSddl(security.userSid, false))
    }
  }
  // An older build's removal would follow a link; a home without a marker is no account's.
  for (const [name] of link && (await markHomeLinked(home)) ? SETUP_FILES : []) {
    await linkFolder(home, name, join(systemHome, name))
  }
}

/** Codex sets this rule itself, but a setup run through a link puts it on the link. */
async function denySandboxedReads(
  { addon }: WindowsSecurity,
  secrets: string,
  homeSecrets: string
): Promise<void> {
  const denied = (path: string): (string | null)[] =>
    (addon.getDaclAces(path)?.aces ?? [])
      .filter((ace) => ace.type === ACCESS_DENIED_ACE_TYPE)
      .map((ace) => ace.sid)
  const present = new Set(denied(secrets))
  const own = (await lstatIfPresent(homeSecrets)) ? denied(homeSecrets) : []
  const sids = [...new Set([...present, ...own])]
  if (sids.length === 0) {
    throw new Error(`sandboxed commands could read ${secrets}`)
  }
  if (sids.length > present.size) {
    // The same rule as Codex's own, beside what the folder inherits.
    const rules = sids.map((sid) => `(D;OICI;0x1301bf;;;${sid})`).join('')
    await addon.setDaclSddlAsync(secrets, `D:${rules}`)
  }
}

async function linkFolder(home: string, name: string, target: string): Promise<void> {
  const folder = join(home, name)
  const current = await lstatIfPresent(folder)
  if (current?.isSymbolicLink()) {
    return
  }
  const refusal = await junctionRefusal(home, target)
  if (refusal) {
    throw refusal
  }
  // `.orca` names are never shared as history.
  const old = join(home, `.orca-old${name}`)
  if (current) {
    await rm(old, { recursive: true, force: true })
    await renameFileWithWindowsRetryAsync(folder, old)
  }
  try {
    await symlink(target, folder, 'junction')
    await stat(folder)
  } catch (error) {
    await removeDirectoryLink(folder).catch(() => {})
    if (current) {
      await renameFileWithWindowsRetryAsync(old, folder)
    }
    throw error
  }
  await rm(old, { recursive: true, force: true }).catch(() => {})
}
