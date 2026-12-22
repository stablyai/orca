import { agyProfileRoutingEnabled } from '../../shared/shell/launch/agents/agy-shell-function'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { durableWriteTempPath, writeFileDurable } from '../filesystem/durable-file-write'
import { readBoundedUserFile } from './antigravity-orca-home-config-sync'
import { privateEntry, readPrivateBytes } from './antigravity-private-file'
import { randomUUID } from 'node:crypto'
import { copyFile, lstat, rm, writeFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { linkFileWithoutOverwrite } from './native-file-credential-archive'

const INSTALLATION_ID = 'installation_id'

/** Never creates agy's folder (MCP sharing); publishes via link so readers never see an empty file. */
export const seedInstallationId = (path: string) => seedSharedFile(path)
export async function seedSharedFile(path: string, initial?: string): Promise<void> {
  const existing = await lstat(path).catch((error: unknown) => {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  })
  if (existing) {
    return
  }
  const tmp = `${path}.${process.pid}-${randomUUID()}.tmp`
  try {
    await writeFile(tmp, initial ?? randomUUID(), { flag: 'wx', mode: 0o600 })
    await linkFileWithoutOverwrite(tmp, path)
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
  } finally {
    await rm(tmp, { force: true })
  }
}

const valid = (bytes?: Buffer | null) =>
  bytes && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(bytes.toString().trim())

export async function installationBytes(source: string, data: string) {
  try {
    source = await realpath(source)
    const entry = await privateEntry(source)
    if (entry?.isFile() && entry.size <= 128n) {
      const bytes = await readBoundedUserFile(source, entry)
      if (bytes && valid(bytes)) {
        return bytes
      }
    }
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      console.warn('[antigravity] Using the shared installation ID.')
    }
  }
  const path = join(data, 'agy-installation-id')
  await seedInstallationId(path)
  const saved = await privateEntry(path)
  const bytes = saved?.isFile() && saved.size <= 128n && (await readBoundedUserFile(path, saved))
  if (!bytes || !valid(bytes)) {
    throw new Error('Invalid private Antigravity installation ID')
  }
  return bytes
}

async function copyIfPresent(source: string, target: string): Promise<void> {
  await copyFile(source, target).catch((error: unknown) => {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
  })
}

/** agy mints an installation_id in every app-data folder lacking one, and Google can block an
 *  account seen on many installs, so each folder Orca runs agy in reuses its home's id. */
export async function shareAntigravityInstallationId(
  homeAppDataDir: string,
  targetAppDataDir: string,
  place: (source: string, target: string) => Promise<void> = copyIfPresent
): Promise<void> {
  const source = join(homeAppDataDir, INSTALLATION_ID)
  if (agyProfileRoutingEnabled()) {
    const target = join(targetAppDataDir, INSTALLATION_ID)
    const bytes = await installationBytes(source, getProfileUserDataPath())
    const e = await privateEntry(target)
    if (
      e?.isFile() &&
      e.nlink === 1n &&
      e.size === BigInt(bytes.length) &&
      (process.platform === 'win32' ||
        (Number(e.uid) === process.getuid?.() && (e.mode & 0o777n) === 0o600n)) &&
      (await readPrivateBytes(target, e, 128)).equals(bytes)
    ) {
      return
    }
    return writeFileDurable(durableWriteTempPath(target), target, bytes, 0o600)
  }
  // A failed seed must not keep an id that already exists from being placed.
  await seedInstallationId(source).catch((error: unknown) => {
    console.warn('[antigravity] installation_id could not be seeded:', error)
  })
  await place(source, join(targetAppDataDir, INSTALLATION_ID)).catch((error: unknown) => {
    console.warn('[antigravity] installation_id could not be shared:', error)
  })
}
