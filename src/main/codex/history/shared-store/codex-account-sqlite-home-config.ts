import { join } from 'node:path'
import { readRawTextFile } from '../../../filesystem/atomic-text-write-async'
import { editCodexConfigToml } from '../../trust/toml/config-toml-hook-trust-async'
import { applyCodexSharedSqliteHome } from '../../configuration/toml/config-toml-shared-sqlite-home'

/** Whether the home's config already points sqlite_home as required without any rewrite. */
export async function hasExpectedSharedSqliteHome(
  accountHome: string,
  sqliteHome: string | null
): Promise<boolean> {
  const current = (await readRawTextFile(join(accountHome, 'config.toml'))) ?? ''
  return applyCodexSharedSqliteHome(current, sqliteHome) === current
}

/** Orca's sqlite_home line in the home's own config; never the user's ~/.codex config. */
export async function writeSharedSqliteHome(
  accountHome: string,
  sqliteHome: string | null
): Promise<void> {
  const configPath = join(accountHome, 'config.toml')
  await editCodexConfigToml(
    configPath,
    (current) => {
      const next = applyCodexSharedSqliteHome(current ?? '', sqliteHome)
      return next === '' && current === null ? null : next
    },
    { backup: false, mode: 0o600 }
  )
}
