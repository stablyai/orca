import { lstat, readdir, rm, rmdir } from 'node:fs/promises'
import type { BigIntStats } from 'node:fs'
import { dirname, join } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { openDirectory } from '../../../shared/open-directory'
import {
  WINDOWS_RM_MAX_RETRIES,
  WINDOWS_RM_RETRY_DELAY_MS
} from '../../../shared/file-write/windows-transient-lock-removal'
import { removeDirectoryLink } from '../../filesystem/merged-directory-link'
import { execSecurityCommand } from '../../macos-keychain/generic-password'
import { claudeConfigDirSpellings, claudeKeychainService } from '../runtime-auth/keychain'
import { ClaudeProfileSurfaceError } from './claude-profile-report'
import {
  collectReverseSharedTargets,
  inspectClaudeProfileRemoval,
  isClaudeOwnedHistoryName,
  listProfileEntries,
  lstatOrNull,
  pathsContains,
  realpathOrNull,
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

async function removeLinkIfPresent(linkPath: string): Promise<void> {
  await removeDirectoryLink(linkPath).catch((error: unknown) => {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
  })
}

async function unlinkLinksInTree(dir: string): Promise<void> {
  for (const name of await readdir(dir).catch(() => [])) {
    const p = join(dir, name)
    const info = await lstat(p).catch(() => null)
    if (info?.isSymbolicLink()) {
      await removeLinkIfPresent(p)
    } else if (info?.isDirectory()) {
      await unlinkLinksInTree(p)
    }
  }
}

async function removeEntry(entryPath: string, info: BigIntStats): Promise<void> {
  if (info.isSymbolicLink()) {
    await removeLinkIfPresent(entryPath)
    return
  }
  if (info.isDirectory()) {
    await unlinkLinksInTree(entryPath)
  }
  await rm(entryPath, RM_OPTS)
}

async function hasRegularFileOrUnreadable(dir: string): Promise<boolean> {
  let found = false
  return walkRegularFiles([dir], () => !(found = true)).then(
    () => found,
    (error) => !isDefinitiveAbsence(error)
  )
}

/** Atomic rmdir-only prune: never deletes concurrently written files or unreadable directories. */
async function pruneEmptyOwnedDir(dir: string): Promise<void> {
  if (await hasRegularFileOrUnreadable(dir)) {
    return
  }
  const pruneBottomUp = async (current: string): Promise<void> => {
    let handle
    try {
      handle = await openDirectory(current)
    } catch {
      return
    }
    const subdirs: string[] = []
    try {
      for await (const dirent of handle) {
        if (dirent.isSymbolicLink()) {
          return
        }
        const child = join(current, dirent.name)
        if (dirent.isDirectory()) {
          if (process.platform === 'win32' && (await lstatOrNull(child))?.isSymbolicLink()) {
            return
          }
          subdirs.push(child)
        } else {
          return
        }
      }
    } finally {
      await handle.close().catch(() => {})
    }
    for (const sub of subdirs) {
      await pruneBottomUp(sub)
    }
    await rmdir(current).catch(() => {})
  }
  await pruneBottomUp(dir)
}

async function removeProtectingReverseTargets(
  dir: string,
  canonDir: string,
  targets: readonly string[]
): Promise<void> {
  for (const { name, path, stat } of await listProfileEntries(dir)) {
    if (stat.isSymbolicLink()) {
      await removeLinkIfPresent(path)
      continue
    }
    const entryCanon = join(canonDir, name)
    if (targets.some((target) => pathsContains(target, entryCanon))) {
      continue
    }
    await (stat.isDirectory() && targets.some((target) => pathsContains(entryCanon, target))
      ? removeProtectingReverseTargets(path, entryCanon, targets)
      : removeEntry(path, stat))
  }
  await rmdir(dir).catch(() => {})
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
  const homeReal = homeStat ? ((await realpathOrNull(home)) ?? home) : home
  const homeEntries = homeStat ? await listProfileEntries(home) : []
  const realOwned = homeEntries
    .filter(({ name, stat }) => !stat.isSymbolicLink() && isClaudeOwnedHistoryName(name))
    .map(({ name }) => name)
  const reverseTargets = homeStat
    ? await collectReverseSharedTargets(args, homeReal, realOwned)
    : []
  if (deleteHistory && reverseTargets.length === 0) {
    await unlinkLinksInTree(folder)
    await rm(folder, RM_OPTS)
    return
  }
  for (const { name, path, stat } of await listProfileEntries(folder)) {
    if (name !== 'home') {
      await removeEntry(path, stat)
    }
  }
  for (const { name, path, stat } of homeEntries) {
    if (stat.isSymbolicLink()) {
      await removeLinkIfPresent(path)
      continue
    }
    const entryCanon = join(homeReal, name)
    if (reverseTargets.some((target) => pathsContains(target, entryCanon))) {
      continue
    }
    if (!deleteHistory && isClaudeOwnedHistoryName(name)) {
      if (stat.isFile()) {
        if (stat.nlink > 1n) {
          await removeEntry(path, stat)
        }
      } else if (stat.isDirectory()) {
        await pruneEmptyOwnedDir(path)
      }
      continue
    }
    if (stat.isDirectory() && reverseTargets.some((target) => pathsContains(entryCanon, target))) {
      await removeProtectingReverseTargets(path, entryCanon, reverseTargets)
      continue
    }
    await removeEntry(path, stat)
  }
  for (const dir of homeStat ? [home, folder] : [folder]) {
    await rmdir(dir).catch(() => {})
  }
}
