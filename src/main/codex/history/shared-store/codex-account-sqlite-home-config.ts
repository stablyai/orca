import { randomUUID } from 'node:crypto'
import { readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { applyCodexSharedSqliteHome } from '../../configuration/toml/config-toml-shared-sqlite-home'
import { runExclusivelyForCodexTrustConfig } from '../../trust/toml/codex-trust-config-mutation-queue'

async function readConfig(configPath: string): Promise<string> {
  try {
    return await readFile(configPath, 'utf8')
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

/** Orca's sqlite_home line in the home's own config; never the user's ~/.codex config. */
export function writeSharedSqliteHome(
  accountHome: string,
  sqliteHome: string | null
): Promise<void> {
  const configPath = join(accountHome, 'config.toml')
  return runExclusivelyForCodexTrustConfig(configPath, async () => {
    // A mirror writing meanwhile wins the race; the line is then applied to its content.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const current = await readConfig(configPath)
      const next = applyCodexSharedSqliteHome(current, sqliteHome)
      if (next === current) {
        return
      }
      const staged = `${configPath}.${randomUUID()}.tmp`
      let renamed = false
      try {
        // Mirrored MCP environment tokens require owner-only writes.
        await writeFile(staged, next, { mode: 0o600 })
        if ((await readConfig(configPath)) === current) {
          await rename(staged, configPath)
          renamed = true
          return
        }
      } finally {
        if (!renamed) {
          await unlink(staged).catch(() => {})
        }
      }
    }
    throw new Error(`Codex config kept changing; sqlite_home not updated in ${configPath}`)
  })
}
