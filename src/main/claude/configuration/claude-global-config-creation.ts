import { randomUUID } from 'node:crypto'
import { lstat, readdir, readlink, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import { isHardLinkUnsupported } from '../../filesystem/hard-link-unsupported-error'
import { linkWithoutReplacing } from '../../filesystem/link-without-replacing'
import { underClaudeConfigLock } from './claude-global-config-lock'

async function missingClaudeConfigSymlinkTarget(configFile: string): Promise<string | null> {
  try {
    if (!(await lstat(configFile)).isSymbolicLink()) {
      return null
    }
    const target = resolve(dirname(configFile), await readlink(configFile))
    await lstat(target)
    return null
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      try {
        return resolve(dirname(configFile), await readlink(configFile))
      } catch {}
    }
    return null
  }
}

/** Claude names a backup to restore only while its config is missing, in its backups folder or beside the file. */
async function hasClaudeConfigBackup(configFile: string): Promise<boolean> {
  const folder = dirname(configFile)
  const prefix = `${basename(configFile)}.backup`
  const listings = await Promise.all(
    [folder, join(folder, 'backups'), join(folder, '.claude', 'backups')].map((dir) =>
      readdir(dir).catch((): string[] => [])
    )
  )
  return listings.some((names) => names.some((name) => name.startsWith(prefix)))
}

/** Call within runSerializedForClaudeConfig. Never replaces a config Claude creates meanwhile ('exists'), nor creates its folder. */
export async function createClaudeGlobalConfig(
  configFile: string,
  config: Record<string, unknown>
): Promise<'updated' | 'exists' | 'missing-config' | 'locked'> {
  // WSL UNC shares have neither hard links nor the guest's file modes.
  if (parseWslUncPath(configFile) || (await hasClaudeConfigBackup(configFile))) {
    return 'missing-config'
  }
  const target = (await missingClaudeConfigSymlinkTarget(configFile)) ?? configFile
  const staged = `${target}.orca-trust-${randomUUID()}.tmp`
  try {
    try {
      // Claude creates its config owner-only.
      await writeFile(staged, `${JSON.stringify(config, null, 2)}\n`, { flag: 'wx', mode: 0o600 })
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        return 'missing-config'
      }
      throw error
    }
    return await underClaudeConfigLock(configFile, async () => {
      try {
        // A link publishes the whole file at once and refuses a name that is taken.
        return (await linkWithoutReplacing(staged, target)) ? 'updated' : 'exists'
      } catch (error) {
        // Without hard links (FAT/exFAT) there is no create-without-replace; leave it to Claude, as before.
        if (isHardLinkUnsupported(error)) {
          return 'missing-config'
        }
        throw error
      }
    })
  } finally {
    await rm(staged, { force: true }).catch(() => {})
  }
}
