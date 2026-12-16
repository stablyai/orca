import { constants, type BigIntStats } from 'node:fs'
import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readlink,
  rename,
  rmdir,
  stat,
  symlink,
  unlink
} from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { homedir } from 'node:os'
import {
  isMirroredProfile,
  publishProfileCopy,
  removeProfileMarker,
  resourceCopyDirectory
} from './codex-managed-home-resource-copy-marker'
import {
  codexProfileMissingMessage,
  codexProfileNameFromFileName
} from '../../../../shared/agent-launch/startup/codex-profile'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'

function absent(error: unknown): null {
  if (!isDefinitiveAbsence(error)) {
    throw error
  }
  return null
}

const retirementPrefix = 'profile-retired-'

async function restoreRetiredProfile(retired: string, file: string, entry: BigIntStats) {
  // Exclude the entry from future recovery before attempting a restore that might conflict.
  const preserved = `${retired}.preserved`
  try {
    await rename(retired, preserved)
  } catch (error) {
    throw new Error(`Could not quarantine profile replacement at ${retired}`, { cause: error })
  }
  try {
    // Windows hard links on a symlink can resolve to its target.
    if (!entry.isFile() && !(entry.isSymbolicLink() && process.platform !== 'win32')) {
      throw new Error('Cannot safely restore the profile entry')
    }
    await link(preserved, file)
  } catch (error) {
    throw new Error(`Profile replacement preserved at ${preserved}`, { cause: error })
  }
  await unlink(preserved)
}

async function recoverRetiredProfiles(home: string): Promise<void> {
  const parent = resourceCopyDirectory(home)
  if (!(await lstat(parent).catch(absent))?.isDirectory()) {
    return
  }
  const directories = await readdir(parent, { withFileTypes: true })
  for (const entry of directories) {
    if (!entry.isDirectory() || !/^profile-retired-[a-zA-Z0-9]{6}$/.test(entry.name)) {
      continue
    }
    const directory = join(parent, entry.name)
    try {
      const names = await readdir(directory)
      const [name] = names
      if (!name) {
        await rmdir(directory)
      } else if (names.length === 1 && codexProfileNameFromFileName(name)) {
        const retired = join(directory, name)
        await restoreRetiredProfile(
          retired,
          join(home, name),
          await lstat(retired, { bigint: true })
        )
        await rmdir(directory)
      }
    } catch (error) {
      console.warn('[codex-home] Profile recovery failed:', directory, error)
    }
  }
}

async function retireProfile(
  file: string,
  target: BigIntStats,
  linkSource?: string
): Promise<boolean> {
  if (target.ino === 0n) {
    return false
  }
  const parent = resourceCopyDirectory(dirname(file))
  await mkdir(parent, { recursive: true })
  if (!(await lstat(parent)).isDirectory()) {
    return false
  }
  // Move first so the inode check and deletion only touch Orca's private path.
  const directory = await mkdtemp(join(parent, retirementPrefix))
  const retired = join(directory, basename(file))
  try {
    await rename(file, retired)
    const entry = await lstat(retired, { bigint: true })
    const owned =
      entry.dev === target.dev &&
      entry.ino === target.ino &&
      entry.birthtimeNs === target.birthtimeNs &&
      (linkSource === undefined
        ? await isMirroredProfile(file, entry)
        : entry.isSymbolicLink() && (await readlink(retired)) === linkSource)
    if (!owned) {
      await restoreRetiredProfile(retired, file, entry)
      return false
    }
    await unlink(retired)
    return true
  } finally {
    // A replacement that could not be restored remains available in this directory.
    await rmdir(directory).catch(() => undefined)
  }
}

async function mirrorProfile(source: string, file: string): Promise<void> {
  const valid = (await stat(source).catch(absent))?.isFile()
  const target = await lstat(file, { bigint: true }).catch(absent)
  if (target?.isSymbolicLink()) {
    if (!valid && (await readlink(file)) === source) {
      await retireProfile(file, target, source)
    }
    return
  }
  if (target) {
    if (!target.isFile() || !(await isMirroredProfile(file, target))) {
      return
    }
    if (valid) {
      const profile = codexProfileNameFromFileName(basename(file))!
      if (
        (await readCodexProfileFile(profile, file)) ===
        (await readCodexProfileFile(profile, source))
      ) {
        return
      }
    }
    if (!(await retireProfile(file, target))) {
      return
    }
  }
  await removeProfileMarker(file)
  if (!valid) {
    return
  }
  try {
    await symlink(source, file)
  } catch (error) {
    if (Object(error).code !== 'EEXIST') {
      await publishProfileCopy(source, file)
    }
  }
}

const syncing = new Map<string, Promise<void>>()

/** Share a launch pass so two panes cannot retire each other's copy. */
export function syncManagedCodexProfiles(home: string): Promise<void> {
  const active = syncing.get(home)
  if (active) {
    return active
  }
  const pass = syncProfiles(home).finally(() => syncing.delete(home))
  syncing.set(home, pass)
  return pass
}

async function syncProfiles(home: string): Promise<void> {
  const system = join(homedir(), '.codex')
  if (system === home) {
    return
  }
  await recoverRetiredProfiles(home).catch((error) =>
    console.warn('[codex-home] Profile recovery failed:', home, error)
  )
  const names = await profileCandidates(home, system)
  for (const name of names) {
    if (codexProfileNameFromFileName(name)) {
      // Only a launch selecting this profile should fail at preflight.
      await mirrorProfile(join(system, name), join(home, name)).catch((error) =>
        console.warn('[codex-home] Profile mirror failed:', name, error)
      )
    }
  }
}

async function profileCandidates(home: string, system: string): Promise<Set<string>> {
  const names = new Set(await readdir(home).catch(() => []))
  if (home !== system) {
    for (const file of await readdir(system).catch(() => [])) {
      names.add(file)
    }
  }
  return names
}

// Predict mirrorProfile without creating the account home or replacing any files.
export async function listCodexProfileNames(home: string): Promise<string[]> {
  const system = join(homedir(), '.codex')
  const candidates = await profileCandidates(home, system)
  const names = await Promise.all(
    Array.from(candidates, async (fileName) => {
      const name = codexProfileNameFromFileName(fileName)
      if (!name) {
        return null
      }
      const file = join(home, fileName)
      try {
        const target = await lstat(file).catch(absent)
        if (home !== system && (!target || (target.isFile() && (await isMirroredProfile(file))))) {
          return (await stat(join(system, fileName))).isFile() ? name : null
        }
        // A dangling account link still blocks inheritance.
        return (target?.isSymbolicLink() ? await stat(file) : target)?.isFile() ? name : null
      } catch {
        return null
      }
    })
  )
  return names.filter((name): name is string => name !== null).sort()
}

/** Refuses a profile path that is not a regular file. It checks with stat, so a FIFO is never opened
 *  and a read cannot wait for a writer. stat follows links, so a linked profile needs its source. */
export async function assertCodexProfileFile(profile: string, file: string): Promise<void> {
  const entry = await stat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
      return null
    }
    throw new Error(codexProfileUnreadableMessage(profile, file, error))
  })
  if (!entry?.isFile()) {
    throw new Error(codexProfileMissingMessage(profile, file))
  }
}

export function codexProfileUnreadableMessage(
  profile: string,
  file: string,
  error: NodeJS.ErrnoException
): string {
  return `Codex profile "${profile}" could not be read: ${file} (${error.code ?? error.message}). Orca did not start Codex.`
}

/** Opens the profile once and reads the object it checked, so a file swapped for a FIFO after the
 *  check is never read. O_NONBLOCK keeps the open of a FIFO from waiting for a writer. The open
 *  follows links, as a profile that Orca linked into a managed home needs. */
export async function readCodexProfileFile(profile: string, file: string): Promise<string> {
  // Windows has no O_NONBLOCK, and no FIFO at a file path.
  const handle = await open(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0)).catch(
    (error: NodeJS.ErrnoException) => {
      // Windows refuses to open a folder; elsewhere the descriptor check below refuses it.
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR' || error.code === 'EISDIR') {
        throw new Error(codexProfileMissingMessage(profile, file))
      }
      throw new Error(codexProfileUnreadableMessage(profile, file, error))
    }
  )
  try {
    if (!(await handle.stat()).isFile()) {
      throw new Error(codexProfileMissingMessage(profile, file))
    }
    return await handle.readFile('utf8').catch((error: NodeJS.ErrnoException) => {
      throw new Error(codexProfileUnreadableMessage(profile, file, error))
    })
  } finally {
    await handle.close()
  }
}

// A fallback copy can outlive the source it mirrored. Only consult the system home.
export async function copiedCodexProfileSource(
  file: string,
  contents?: string
): Promise<string | null> {
  const name = basename(file)
  const source = join(homedir(), '.codex', name)
  if (file === source || !(await isMirroredProfile(file))) {
    return null
  }
  const profile = codexProfileNameFromFileName(name)!
  if (
    (contents ?? (await readCodexProfileFile(profile, file))) !==
    (await readCodexProfileFile(profile, source))
  ) {
    throw new Error(
      `The managed Codex profile "${profile}" is stale. Retry the launch to refresh it.`
    )
  }
  return source
}
