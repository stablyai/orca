import { rm, rmdir, stat, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { renameFileWithWindowsRetryAsync } from '#shared/file-write/windows-retry-file-operations'
import { ensureDirectory } from '../../../filesystem/ensure-directory'
import {
  junctionRefusal,
  lstatIfPresent,
  removeDirectoryLink
} from '../../../filesystem/merged-directory-link'
import { getSystem32ExePath } from '../../../windows/windows-command-paths'
import {
  isSameDirectory,
  markHomeLinked
} from '../../history/shared-store/codex-account-history-fastpath'
import { namesStoreFolder } from '../../history/shared-store/codex-account-memories-tree'
import { getSystemCodexHomePath } from './codex-home-paths'
import { hasSandboxAce, LAUNCH_WAIT_MS } from './codex-windows-sandbox-read-grant'

const SECRETS = '.sandbox-secrets'
const PASSWORDS = 'sandbox_users.json'

let queue: Promise<void> = Promise.resolve()

export const whenCodexSandboxSetupPassEnds = (): Promise<void> => queue

/**
 * A Codex setup resets the passwords of the PC's two sandbox accounts but saves them in its own home
 * only, so homes lock each other out (#15778). Links every account home to ~/.codex's passwords.
 */
export async function shareCodexSandboxSetup(
  home: string,
  accountHomes: () => readonly string[]
): Promise<void> {
  if (process.platform !== 'win32') {
    return
  }
  const systemHome = getSystemCodexHomePath()
  const share = (next: string): Promise<void> =>
    sharePasswords(next, systemHome).catch((error) =>
      console.warn('[codex] sandbox passwords stay private', next, error)
    )
  const previous = queue
  const ready = new Promise<void>((resolve) => {
    queue = previous
      .then(async () => {
        await share(home)
        if (await isFilled(join(systemHome, SECRETS, PASSWORDS))) {
          resolve()
        }
        for (const other of accountHomes().filter((path) => path !== home)) {
          await share(other)
        }
        // Another home's setup may only now be there to link to.
        await share(home)
      })
      .catch((error) => console.warn('[codex] sandbox password sharing failed', error))
      .finally(resolve)
  })
  await Promise.race([ready, delay(LAUNCH_WAIT_MS, undefined, { ref: false })])
}

const isFilled = (file: string): Promise<boolean> =>
  stat(file).then(
    (entry) => entry.isFile() && entry.size > 0,
    () => false
  )

/** A setup through a link never renews Codex's rule here; one for a removed group shows no name. */
const isDenied = (folder: string): Promise<boolean> =>
  hasSandboxAce(getSystem32ExePath('icacls.exe'), folder, '(OI)(CI)(DENY)(M)')

async function sharePasswords(home: string, systemHome: string): Promise<void> {
  if (await isSameDirectory(home, systemHome)) {
    return
  }
  const folder = join(home, SECRETS)
  const shared = join(systemHome, SECRETS)
  const current = await lstatIfPresent(folder)
  if (current?.isSymbolicLink()) {
    const usable = (): Promise<boolean> =>
      stat(folder).then(
        async () => !(await lstatIfPresent(shared))?.isSymbolicLink() && isDenied(shared),
        () => false
      )
    if ((await namesStoreFolder(folder, systemHome, SECRETS)) && !(await usable())) {
      await removeDirectoryLink(folder)
    }
    return
  }
  // The marker is empty or gone while a setup runs.
  if (current && !(await isFilled(join(home, '.sandbox', 'setup_marker.json')))) {
    return
  }
  const target = await lstatIfPresent(shared)
  const filled = await isFilled(join(shared, PASSWORDS))
  const source = filled ? shared : folder
  if (
    target?.isSymbolicLink() ||
    !(await isFilled(join(source, PASSWORDS))) ||
    !(await isDenied(source))
  ) {
    return
  }
  await ensureDirectory(systemHome)
  const refusal = await junctionRefusal(home, systemHome)
  if (refusal) {
    throw refusal
  }
  // An older build's removal would follow a link; a home without a marker is no account's.
  if (!(await markHomeLinked(home))) {
    return
  }
  // `.orca` names are never shared as history.
  const aside = join(home, `.orca-old${SECRETS}`)
  let moved = shared
  if (filled) {
    if (current) {
      await removePasswordFolder(aside)
    }
    // Files that are not Codex's stay there.
    moved = (await lstatIfPresent(aside)) ? `${aside}-${Date.now()}` : aside
  } else if (target) {
    // An interrupted setup leaves an empty folder; one that holds anything stays and fails here.
    await rmdir(shared)
  }
  if (current) {
    await renameFileWithWindowsRetryAsync(folder, moved)
  }
  try {
    await symlink(shared, folder, 'junction')
  } catch (error) {
    if (current) {
      await renameFileWithWindowsRetryAsync(moved, folder)
    }
    throw error
  }
  await removePasswordFolder(filled && current ? moved : aside)
}

async function removePasswordFolder(folder: string): Promise<void> {
  await rm(join(folder, PASSWORDS), { force: true })
  await rmdir(folder).catch(() => {})
}
