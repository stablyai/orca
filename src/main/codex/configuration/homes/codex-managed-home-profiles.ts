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

function sameEntry(a: BigIntStats, b: BigIntStats): boolean {
  return a.ino !== 0n && a.dev === b.dev && a.ino === b.ino && a.birthtimeNs === b.birthtimeNs
}

async function restoreRetiredProfile(retired: string, file: string, entry: BigIntStats) {
  try {
    // Windows hard links on a symlink can resolve to its target.
    if (!entry.isFile() && !(entry.isSymbolicLink() && process.platform !== 'win32')) {
      throw new Error('Cannot safely restore the profile entry')
    }
    await link(retired, file)
  } catch (error) {
    if (Object(error).code !== 'EEXIST') {
      throw new Error(`Could not restore ${file}. The profile remains at ${retired}`, {
        cause: error
      })
    }
    // The destination may be our own hard link from an interrupted restore.
    const active = await lstat(file, { bigint: true }).catch(absent)
    if (!active || !sameEntry(entry, active)) {
      const preserved = `${retired}.preserved`
      await rename(retired, preserved)
      throw new Error(`Profile replacement preserved at ${preserved}`, { cause: error })
    }
  }
  await unlink(retired)
}

async function recoverRetiredProfiles(home: string): Promise<Set<string>> {
  const blocked = new Set<string>()
  const parent = resourceCopyDirectory(home)
  if (!(await lstat(parent).catch(absent))?.isDirectory()) {
    return blocked
  }
  const directories = await readdir(parent, { withFileTypes: true })
  for (const entry of directories) {
    if (!entry.isDirectory() || !/^profile-retired-[a-zA-Z0-9]{6}$/.test(entry.name)) {
      continue
    }
    const directory = join(parent, entry.name)
    const names = await readdir(directory).catch(absent)
    if (!names) {
      continue
    }
    const [name] = names
    try {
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
      if (name) {
        blocked.add(name)
      }
      console.warn('[codex-home] Profile recovery failed:', directory, error)
    }
  }
  return blocked
}

async function retireProfileLink(
  file: string,
  target: BigIntStats,
  linkSource: string
): Promise<void> {
  if (target.ino === 0n) {
    return
  }
  const parent = resourceCopyDirectory(dirname(file))
  await mkdir(parent, { recursive: true })
  if (!(await lstat(parent)).isDirectory()) {
    return
  }
  // Move first so the inode check and deletion only touch Orca's private path.
  const directory = await mkdtemp(join(parent, retirementPrefix))
  const retired = join(directory, basename(file))
  try {
    await rename(file, retired)
    const entry = await lstat(retired, { bigint: true })
    const owned =
      sameEntry(entry, target) && entry.isSymbolicLink() && (await readlink(retired)) === linkSource
    if (!owned) {
      await restoreRetiredProfile(retired, file, entry)
      return
    }
    await unlink(retired)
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
      await retireProfileLink(file, target, source)
    }
    return
  }
  // An editor may still hold the copy open. Only the user can move it aside.
  if (target) {
    return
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
  const blocked = await recoverRetiredProfiles(home).catch((error) => {
    console.warn('[codex-home] Profile recovery failed:', home, error)
    return null
  })
  if (!blocked) {
    return
  }
  const names = await profileCandidates(home, system)
  for (const name of names) {
    if (codexProfileNameFromFileName(name) && !blocked.has(name)) {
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
        if (home !== system && !target) {
          return (await stat(join(system, fileName))).isFile() ? name : null
        }
        await copiedCodexProfileSource(file)
        // A dangling account link still blocks inheritance.
        return (target?.isSymbolicLink() ? await stat(file) : target)?.isFile() ? name : null
      } catch {
        return null
      }
    })
  )
  return names.filter((name): name is string => name !== null).sort()
}

export async function syncManagedCodexProfilesForHome(
  home: string | null | undefined
): Promise<void> {
  if (home) {
    await syncManagedCodexProfiles(home)
  }
}

export async function assertCodexProfileFile(profile: string, file: string): Promise<void> {
  const handle = await openCodexProfileFile(profile, file)
  await handle.close()
}

export function codexProfileUnreadableMessage(
  profile: string,
  file: string,
  error: NodeJS.ErrnoException
): string {
  return `Codex profile "${profile}" could not be read: ${file} (${error.code ?? error.message}). Orca did not start Codex.`
}

async function openCodexProfileFile(profile: string, file: string) {
  // Open before checking the descriptor. O_NONBLOCK keeps a FIFO from waiting for a writer.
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
    return handle
  } catch (error) {
    await handle.close()
    throw error
  }
}

export async function readCodexProfileFile(profile: string, file: string): Promise<string> {
  const handle = await openCodexProfileFile(profile, file)
  try {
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
  const stale = new Error(
    `The managed Codex profile "${profile}" is stale. Move "${file}" aside and ensure "${source}" exists before retrying.`
  )
  if (
    !(await stat(source).catch(absent))?.isFile() ||
    (contents ?? (await readCodexProfileFile(profile, file))) !==
      (await readCodexProfileFile(profile, source))
  ) {
    throw stale
  }
  return source
}
