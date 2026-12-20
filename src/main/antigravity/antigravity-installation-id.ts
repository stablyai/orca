import { agyProfileRoutingEnabled } from '../../shared/shell/launch/agents/agy-shell-function'
import { randomUUID } from 'node:crypto'
import { copyFile, lstat, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { linkFileWithoutOverwrite } from './native-file-credential-archive'

const INSTALLATION_ID = 'installation_id'

/** Never creates agy's folder (MCP sharing); publishes via link so readers never see an empty file. */
export async function seedInstallationId(path: string): Promise<void> {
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
    await writeFile(tmp, randomUUID(), { flag: 'wx', mode: 0o600 })
    await linkFileWithoutOverwrite(tmp, path)
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
  } finally {
    await rm(tmp, { force: true })
  }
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
  // A failed seed must not keep an id that already exists from being placed.
  if (!agyProfileRoutingEnabled()) {
    await seedInstallationId(source).catch((error: unknown) => {
      console.warn('[antigravity] installation_id could not be seeded:', error)
    })
  }
  await place(source, join(targetAppDataDir, INSTALLATION_ID)).catch((error: unknown) => {
    console.warn('[antigravity] installation_id could not be shared:', error)
  })
}
