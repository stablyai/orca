import { lstat, readdir, rm, rmdir } from 'node:fs/promises'
import type { BigIntStats } from 'node:fs'
import { dirname, join } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import {
  WINDOWS_RM_MAX_RETRIES,
  WINDOWS_RM_RETRY_DELAY_MS
} from '../../../shared/file-write/windows-transient-lock-removal'
import { removeDirectoryLink } from '../../filesystem/merged-directory-link'
import { execSecurityCommand } from '../../macos-keychain/generic-password'
import { claudeConfigDirSpellings, claudeKeychainService } from '../runtime-auth/keychain'
import { ClaudeProfileSurfaceError } from './claude-profile-report'
import {
  collectReverseSharedNames,
  inspectClaudeProfileRemoval,
  isClaudeOwnedHistoryName,
  listProfileEntries,
  lstatOrNull,
  validatedClaudeProfileHomeAsync,
  walkRegularFiles,
  type ProfileRemovalArgs
} from './claude-profile-removal-inspection'

export { inspectClaudeProfileRemoval, isClaudeOwnedHistoryName }

const RM_OPTS = {
  recursive: true,
  force: true,
  maxRetries: WINDOWS_RM_MAX_RETRIES,
  retryDelay: WINDOWS_RM_RETRY_DELAY_MS
} as const

async function unlinkLinksInTree(dir: string): Promise<void> {
  for (const name of await readdir(dir).catch(() => [])) {
    const p = join(dir, name)
    const info = await lstat(p).catch(() => null)
    if (info?.isSymbolicLink()) {
      await removeDirectoryLink(p)
    } else if (info?.isDirectory()) {
      await unlinkLinksInTree(p)
    }
  }
}

async function hasRegularFileOrUnreadable(dir: string): Promise<boolean> {
  let found = false
  return walkRegularFiles([dir], () => !(found = true)).then(
    () => found,
    (error) => !isDefinitiveAbsence(error)
  )
}

/** Removes current profiles only; legacy `claude-accounts/` folders stay untouched. */
export async function removeClaudeProfileFolder(
  args: ProfileRemovalArgs & { deleteHistory?: boolean }
): Promise<void> {
  const deleteHistory = args.deleteHistory === true
  const { home, userHome } = await validatedClaudeProfileHomeAsync(args)
  if (process.platform === 'darwin') {
    for (const spelling of await claudeConfigDirSpellings(home, userHome)) {
      for (let i = 0; i < 4; i += 1) {
        const key = claudeKeychainService(spelling)
        if (
          !(await execSecurityCommand(['delete-generic-password', '-s', key]).then(
            () => true,
            () => false
          ))
        ) {
          break
        }
      }
    }
  }
  const folder = dirname(home)
  const [folderStat, homeStat] = await Promise.all([lstatOrNull(folder), lstatOrNull(home)])
  if (!folderStat) {
    return
  }
  const isBadDir = (s: BigIntStats | null) => Boolean(s && (s.isSymbolicLink() || !s.isDirectory()))
  if (isBadDir(folderStat) || isBadDir(homeStat)) {
    throw new ClaudeProfileSurfaceError('invalid-profile', 'Claude profile path is not a directory')
  }
  const homeEntries = homeStat ? await listProfileEntries(home) : []
  const realOwned = homeEntries
    .filter(({ name, stat }) => !stat.isSymbolicLink() && isClaudeOwnedHistoryName(name))
    .map(({ name }) => name)
  const reverseShared = homeStat
    ? await collectReverseSharedNames(args, home, realOwned)
    : new Set<string>()
  if (deleteHistory && reverseShared.size === 0) {
    await unlinkLinksInTree(folder)
    await rm(folder, RM_OPTS)
    return
  }
  const removeOrWarn = async (entryPath: string, info: BigIntStats): Promise<void> => {
    try {
      if (info.isSymbolicLink()) {
        await removeDirectoryLink(entryPath)
      } else {
        if (info.isDirectory()) {
          await unlinkLinksInTree(entryPath)
        }
        await rm(entryPath, RM_OPTS)
      }
    } catch (error) {
      if (deleteHistory) {
        throw error
      }
      console.warn('[claude-profile] Could not remove account entry:', entryPath, error)
    }
  }
  for (const { name, path, stat } of await listProfileEntries(folder)) {
    if (name !== 'home') {
      await removeOrWarn(path, stat)
    }
  }
  for (const { name, path, stat } of homeEntries) {
    const keepOwned =
      !deleteHistory &&
      !stat.isSymbolicLink() &&
      isClaudeOwnedHistoryName(name) &&
      ((stat.isFile() && stat.nlink <= 1n) ||
        (stat.isDirectory() && (await hasRegularFileOrUnreadable(path))))
    if (!reverseShared.has(name) && !keepOwned) {
      await removeOrWarn(path, stat)
    }
  }
  for (const dir of homeStat ? [home, folder] : [folder]) {
    await rmdir(dir).catch(() => {})
  }
}
