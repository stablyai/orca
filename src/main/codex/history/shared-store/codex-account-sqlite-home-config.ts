import { randomUUID } from 'node:crypto'
import { readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import {
  applyCodexSharedSqliteHome,
  hasCodexSqliteHomeConfig,
  readCodexSharedSqliteHome
} from '../../configuration/toml/config-toml-shared-sqlite-home'
import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-paths'

async function readConfig(configPath: string, signal?: AbortSignal): Promise<string> {
  try {
    return await readFile(configPath, { encoding: 'utf8', signal })
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return ''
    }
    throw error
  }
}

/** Whether the home's config already points sqlite_home as required without any rewrite. */
export async function hasExpectedSharedSqliteHome(
  accountHome: string,
  sqliteHome: string | null
): Promise<boolean> {
  const current = await readConfig(join(accountHome, 'config.toml'))
  return applyCodexSharedSqliteHome(current, sqliteHome) === current
}

/** Whether Codex in `accountHome` (null: ~/.codex) reads its goals from the shared store, as the
 *  history pass points it (`codex-account-history-passes`); a user's own sqlite_home does not. */
export async function codexHomeUsesSharedStore(
  accountHome: string | null,
  signal?: AbortSignal
): Promise<boolean> {
  const storeHome = getSystemCodexHomePath()
  if (accountHome === null || accountHome === storeHome) {
    return true
  }
  const config = await readConfig(join(accountHome, 'config.toml'), signal)
  // The home's own sqlite_home outranks CODEX_SQLITE_HOME, so only Orca's line to the store counts.
  return hasCodexSqliteHomeConfig(config)
    ? readCodexSharedSqliteHome(config) === storeHome
    : Boolean(process.env.CODEX_SQLITE_HOME?.trim())
}

/** Orca's sqlite_home line in the home's own config; never the user's ~/.codex config. */
export async function writeSharedSqliteHome(
  accountHome: string,
  sqliteHome: string | null
): Promise<void> {
  const configPath = join(accountHome, 'config.toml')
  // A mirror writing meanwhile wins the race; the line is then applied to its content.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const current = await readConfig(configPath)
    const next = applyCodexSharedSqliteHome(current, sqliteHome)
    if (next === current) {
      return
    }
    const staged = `${configPath}.${randomUUID()}.tmp`
    // Mirrored MCP environment tokens require owner-only writes.
    await writeFile(staged, next, { mode: 0o600 })
    if ((await readConfig(configPath)) === current) {
      await rename(staged, configPath)
      return
    }
    await unlink(staged)
  }
  throw new Error(`Codex config kept changing; sqlite_home not updated in ${configPath}`)
}
