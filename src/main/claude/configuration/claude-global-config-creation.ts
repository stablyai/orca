import { randomUUID } from 'node:crypto'
import { readdir, readlink, realpath, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import { isHardLinkUnsupported } from '../../filesystem/hard-link-unsupported-error'
import { linkWithoutReplacing } from '../../filesystem/link-without-replacing'
import { underClaudeConfigLock } from './claude-global-config-lock'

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

/** Null when the config is not a link. */
function readConfigLink(configFile: string): Promise<string | null> {
  return readlink(configFile).catch(() => null)
}

/** The file a dangling config link names; null when its folder is missing too. */
async function resolveDanglingConfigLink(configFile: string, link: string): Promise<string | null> {
  try {
    // join() would collapse a `..` that has to be followed from the real folder.
    const target = isAbsolute(link) ? link : `${await realpath(dirname(configFile))}/${link}`
    return join(await realpath(dirname(target)), basename(target))
  } catch {
    return null
  }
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
  const link = await readConfigLink(configFile)
  const target = link === null ? configFile : await resolveDanglingConfigLink(configFile, link)
  if (target === null) {
    return 'missing-config'
  }
  const staged = `${target}.orca-trust-${randomUUID()}.tmp`
  try {
    try {
      // Claude creates its config owner-only.
      await writeFile(staged, `${JSON.stringify(config, null, 2)}\n`, { flag: 'wx', mode: 0o600 })
    } catch (error) {
      // Sign-in can still replace a link whose target folder is read-only.
      if (link !== null || isDefinitiveAbsence(error)) {
        return 'missing-config'
      }
      throw error
    }
    return await underClaudeConfigLock(configFile, async () => {
      // The link now names another file, which may exist; the caller looks again.
      if ((await readConfigLink(configFile)) !== link) {
        return 'exists'
      }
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
