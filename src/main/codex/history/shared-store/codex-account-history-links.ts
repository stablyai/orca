import { mkdir, unlink, writeFile } from 'node:fs/promises'
import { basename, join, relative } from 'node:path'
import {
  DirectoryLinkError,
  MERGE_PENDING_SUFFIX,
  isLinkedDirectory,
  lstatIfPresent,
  mergeDirectoryIntoLink,
  removeDirectoryLink
} from '../../../filesystem/merged-directory-link'
import { COORDINATION_LOCK } from './codex-thread-lock-probe-scripts'
import {
  holdsThreadLock,
  keepsThreadLock,
  moveIdleThreadLockFolder,
  type LockFolderBusy,
  WRITER_LOCKS
} from './codex-thread-writer-locks'
import { writeSharedSqliteHome } from './codex-account-sqlite-home-config'
import {
  PRE_SHARE_DATABASES_DIR,
  SET_ASIDE_ROLLOUTS_DIR,
  recordCodexHistoryLeftBehind
} from './codex-account-history-cleanup-manifest'
import { readEntries } from './codex-account-history-folder-listing'
import {
  hasUnaccountedHistoryLinks,
  previousHistoryStore,
  recordHistoryStoreBeforeLinking
} from './codex-account-history-store-provenance'
import {
  HISTORY_DIRECTORIES,
  STORE_DIRECTORIES,
  UNSHARE_PENDING,
  isCodexAccountHistoryCleanlyLinked,
  isSameDirectory,
  isSharedDirectoryName,
  markHomeLinked,
  recordIndexPending,
  sharedDirectoryNames
} from './codex-account-history-fastpath'
import { setAsideCodexDatabases } from './codex-account-databases-set-aside'
import { migrateStaleMemoriesLinks } from './codex-account-memories-migration'
import {
  forgetSettledConflicts,
  recordSettledConflicts
} from './codex-account-history-settled-conflicts'
import {
  compressedRolloutsFirst,
  holdsRolloutTwins,
  isRolloutTwinKeptFromStore
} from '../rollouts/codex-rollout-compressed-twin'

function recordSharedPass(
  args: CodexAccountHistoryShareArgs,
  outcome: 'shared' | 'incomplete'
): Promise<void> {
  return recordCodexHistoryLeftBehind({
    accountHome: args.accountHome,
    storeHome: args.storeHome,
    outcome,
    databasesMovedToStore: args.sqliteHome !== null
  }).catch(args.onWarning)
}

/**
 * `shared` once the home's history resolves to the store; `incomplete` when it does but some entry
 * failed to move (a later pass retries it); `private` when a step refused.
 */
export type CodexAccountHistoryShareResult = 'shared' | 'incomplete' | 'private' | LockFolderBusy

export type CodexAccountHistoryShareArgs = {
  accountHome: string
  storeHome: string
  assertStoreCurrent?: () => Promise<void>
  /** Where Codex keeps the store's databases, written into the home's config; null writes none. */
  sqliteHome: string | null
  /** Rollouts the store's index still has to learn, one empty file each, shared by every account. */
  indexPendingDir: string
  platform: NodeJS.Platform
  onWarning: (error: unknown) => void
}

/** Both history folders: Codex archives by moving a rollout between them. */
export async function isCodexAccountHistoryLinked(
  accountHome: string,
  storeHome: string
): Promise<boolean> {
  const linked = await Promise.all(
    [...HISTORY_DIRECTORIES].map((name) =>
      isLinkedDirectory(join(accountHome, name), join(storeHome, name))
    )
  )
  return linked.every(Boolean)
}

/**
 * Replaces the account home's folders with links into the store (the user's ~/.codex), moving
 * the home's own entries there first; the store's copy wins a name conflict and the home's copy
 * stays in `<folder>.orca-profile-merge`, and a rollout form the store must not hold beside its
 * twin waits in `.orca-set-aside-rollouts`. Nothing is deleted. Codex's databases follow once the
 * history is linked.
 */
export async function shareCodexAccountHistory(
  args: CodexAccountHistoryShareArgs
): Promise<CodexAccountHistoryShareResult> {
  await args.assertStoreCurrent?.()
  if (await isSameDirectory(args.accountHome, args.storeHome)) {
    // Linking the store into itself would park its history in a pending folder.
    return 'private'
  }
  if (
    await isCodexAccountHistoryCleanlyLinked({
      accountHome: args.accountHome,
      storeHome: args.storeHome,
      sqliteHome: args.sqliteHome,
      platform: args.platform
    })
  ) {
    // Skips only the relinking and lock probes; the manifest still counts this run's shared pass.
    await recordSharedPass(args, 'shared')
    return 'shared'
  }
  await forgetSettledConflicts(args.accountHome)
  // An older build's recursive removal would follow a junction and delete the store's history.
  if (args.platform === 'win32' && !(await markHomeLinked(args.accountHome))) {
    return 'private'
  }
  // A thread lock a merge kept apart guards that thread beside the store's own lock.
  const keptLocks = join(args.accountHome, `${WRITER_LOCKS}${MERGE_PENDING_SUFFIX}`)
  if ((await keepsThreadLock(keptLocks)) && (await holdsThreadLock(keptLocks))) {
    return 'busy'
  }
  const accountLocks = join(args.accountHome, WRITER_LOCKS)
  const storeLocks = join(args.storeHome, WRITER_LOCKS)
  await Promise.all(
    [WRITER_LOCKS, ...STORE_DIRECTORIES].map((name) =>
      mkdir(join(args.storeHome, name), { recursive: true })
    )
  )
  let failed = false
  const onWarning = (error: unknown): void => {
    // A kept conflict is final; anything else left an entry behind for a later pass.
    failed ||= !(error instanceof DirectoryLinkError && error.code === 'retained-conflict')
    args.onWarning(error)
  }
  const link = (name: string) =>
    mergeDirectoryIntoLink({
      source: join(args.accountHome, name),
      destination: join(args.storeHome, name),
      platform: args.platform,
      onWarning,
      beforeLink: args.assertStoreCurrent,
      beforeShare: async (path) => {
        if (HISTORY_DIRECTORIES.has(name)) {
          await recordIndexPending(args.indexPendingDir, path)
        }
        await args.assertStoreCurrent?.()
      },
      ...(HISTORY_DIRECTORIES.has(name) && {
        setAsidePath: async (from: string, to: string) =>
          (await isRolloutTwinKeptFromStore(from, to))
            ? join(
                args.accountHome,
                SET_ASIDE_ROLLOUTS_DIR,
                name,
                relative(join(args.storeHome, name), to)
              )
            : null,
        movesWhole: async (folder: string) => !(await holdsRolloutTwins(folder)),
        // The `.zst` reaches the store first, so its `.jsonl` is set aside only beside it.
        entryOrder: compressedRolloutsFirst
      }),
      // A thread lock is never dropped unproven; only an empty coordination file is.
      dropEmptyConflicts: name.endsWith('-locks')
        ? (path) => name !== WRITER_LOCKS || basename(path) === COORDINATION_LOCK
        : undefined
    })
  // Once linked, both names are one folder: no twin can exist, so there is nothing to hold.
  if (!(await isLinkedDirectory(accountLocks, storeLocks))) {
    try {
      // A held lock file moves by hard link, so its inode keeps guarding the thread.
      const previous = await previousHistoryStore(args.accountHome, args.storeHome)
      const oldLocks = previous && join(previous, WRITER_LOCKS)
      const moved = await moveIdleThreadLockFolder(args.accountHome, args.storeHome, async () => {
        await args.assertStoreCurrent?.()
        // Only detach links proven by the prior sharing manifest, while both lock folders are idle.
        if (previous && oldLocks && (await isLinkedDirectory(accountLocks, oldLocks))) {
          if (!(await detachFromStore({ ...args, storeHome: previous }))) {
            throw new Error('Could not detach the previous Codex history store')
          }
          if (await isLinkedDirectory(accountLocks, oldLocks)) {
            await removeDirectoryLink(accountLocks)
          }
        }
        await link(WRITER_LOCKS)
      })
      if (moved !== 'moved') {
        const shared =
          moved === 'held' && (await isCodexAccountHistoryLinked(args.accountHome, args.storeHome))
        return shared ? 'shared' : moved === 'held' ? 'busy' : moved
      }
    } catch (error) {
      onWarning(error)
      return 'private'
    }
  }
  // A user's own link elsewhere would split the lock namespace from the history's.
  if (!(await isLinkedDirectory(accountLocks, storeLocks))) {
    return 'private'
  }
  // A thread locked in both homes since the check: history stays apart until that lock is free.
  if (await keepsThreadLock(keptLocks)) {
    return 'busy'
  }
  await recordHistoryStoreBeforeLinking(args.accountHome, args.storeHome)
  if (
    !(await migrateStaleMemoriesLinks({
      accountHome: args.accountHome,
      storeHome: args.storeHome,
      platform: args.platform,
      onWarning
    }))
  ) {
    failed = true
  }
  for (const name of await sharedDirectoryNames(args.storeHome, args.accountHome)) {
    await args.assertStoreCurrent?.()
    try {
      await link(name)
    } catch (error) {
      onWarning(error)
    }
  }
  if (!(await isCodexAccountHistoryLinked(args.accountHome, args.storeHome))) {
    return 'private'
  }
  await args.assertStoreCurrent?.()
  await writeSharedSqliteHome(args.accountHome, args.sqliteHome)
  const result = failed ? 'incomplete' : 'shared'
  if (result === 'shared') {
    await recordSettledConflicts(args.accountHome, args.storeHome).catch(args.onWarning)
  }
  await recordSharedPass(args, result)
  return result
}

/**
 * Sharing turned off: later conversations stay private. History links become fresh empty folders,
 * stale memories links from older builds copy back into real folders, and the home's pre-share
 * databases (they list files that now live in the store) move aside so Codex starts a private
 * index. History already shared stays in the store. False when a link or migration stayed.
 */
export async function unshareCodexAccountHistory(args: UnshareArgs): Promise<boolean> {
  let complete = true
  try {
    const previous = await previousHistoryStore(args.accountHome, args.storeHome)
    if (previous) {
      complete = await detachFromStore({ ...args, storeHome: previous })
    }
  } catch (error) {
    complete = false
    args.onWarning(error)
  }
  const currentDetached = await detachFromStore({ ...args, preserveRecovery: !complete })
  const unaccounted = await hasUnaccountedHistoryLinks(args.accountHome)
  if (unaccounted) {
    args.onWarning(new Error('Codex history links remain without verified store ownership'))
  }
  return currentDetached && complete && !unaccounted
}

type UnshareArgs = {
  accountHome: string
  storeHome: string
  platform?: NodeJS.Platform
  onWarning: (error: unknown) => void
  preserveRecovery?: boolean
}

async function detachFromStore(args: UnshareArgs): Promise<boolean> {
  let memoriesMigrated = true
  if (!(await isSameDirectory(args.accountHome, args.storeHome))) {
    memoriesMigrated = await migrateStaleMemoriesLinks({
      accountHome: args.accountHome,
      storeHome: args.storeHome,
      platform: args.platform ?? process.platform,
      onWarning: args.onWarning
    })
  }
  let unlinked = false
  let unshareComplete = true
  for (const entry of await readEntries(args.accountHome)) {
    const link = join(args.accountHome, entry.name)
    if (
      !isSharedDirectoryName(entry.name) ||
      // Lock folders stay shared: swapping them could split a live writer's namespace.
      entry.name.endsWith('-locks') ||
      !(await isLinkedDirectory(link, join(args.storeHome, entry.name)))
    ) {
      continue
    }
    try {
      if (!unlinked) {
        await writeFile(join(args.accountHome, UNSHARE_PENDING), '')
      }
      await removeDirectoryLink(link)
      await mkdir(link)
      unlinked = true
    } catch (error) {
      unshareComplete = false
      args.onWarning(error)
    }
  }
  await writeSharedSqliteHome(args.accountHome, null)
  if (args.preserveRecovery) {
    return memoriesMigrated && unshareComplete
  }
  const pending = join(args.accountHome, UNSHARE_PENDING)
  if (!unlinked && !(await lstatIfPresent(pending))) {
    return memoriesMigrated && unshareComplete
  }
  const holding = join(args.accountHome, PRE_SHARE_DATABASES_DIR, String(Date.now()))
  if (!(await setAsideCodexDatabases(args.accountHome, holding, args.onWarning))) {
    unshareComplete = false
  }
  if (unshareComplete) {
    await unlink(pending)
  }
  await recordCodexHistoryLeftBehind({
    accountHome: args.accountHome,
    storeHome: args.storeHome,
    outcome: 'unshared',
    databasesMovedToStore: false
  }).catch(args.onWarning)
  return memoriesMigrated && unshareComplete
}

/** Rollout file names whose rows the store's index still owes. */
export async function listCodexIndexPendingRollouts(pendingDir: string): Promise<string[]> {
  const entries = await readEntries(pendingDir)
  return entries.filter((entry) => entry.isFile()).map((entry) => entry.name)
}
