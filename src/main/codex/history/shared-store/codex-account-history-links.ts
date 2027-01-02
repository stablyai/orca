import { mkdir, unlink, writeFile } from 'node:fs/promises'
import { basename, join, relative } from 'node:path'
import {
  DirectoryLinkError,
  MERGE_PENDING_SUFFIX,
  isLinkedDirectory,
  junctionRefusal,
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
import { replaceUnreadableLinks, storeLinkState } from './codex-account-unreadable-links'
import {
  forgetSettledConflicts,
  recordSettledConflicts
} from './codex-account-history-settled-conflicts'
import {
  compressedRolloutsFirst,
  holdsRolloutTwins,
  isRolloutTwinKeptFromStore
} from '../rollouts/codex-rollout-compressed-twin'
import { ensureDirectory } from '../../../filesystem/ensure-directory'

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

/** Answers a home whose links Codex can't follow on this machine; null when it can. */
async function refuseUnreadableJunctions(
  args: CodexAccountHistoryShareArgs,
  storeLocks: string
): Promise<CodexAccountHistoryShareResult | null> {
  const refusal = await junctionRefusal(args.accountHome, storeLocks)
  if (!refusal) {
    return null
  }
  for (const name of HISTORY_DIRECTORIES) {
    if (await storeLinkState(args.accountHome, args.storeHome, name)) {
      // Another session that can follow the links set this home up and may be using it.
      throw refusal
    }
  }
  // Codex can't go through the links either and fails to start on them.
  args.onWarning(refusal)
  return (await replaceUnreadableLinks(args.accountHome, args.storeHome)) ? 'private' : 'busy'
}

/** Moves one of the home's folders into the store and leaves a link in its place. */
function linkFolderIntoStore(
  args: CodexAccountHistoryShareArgs,
  name: string,
  onWarning: (error: unknown) => void
): ReturnType<typeof mergeDirectoryIntoLink> {
  return mergeDirectoryIntoLink({
    source: join(args.accountHome, name),
    destination: join(args.storeHome, name),
    platform: args.platform,
    onWarning,
    beforeShare: HISTORY_DIRECTORIES.has(name)
      ? (path) => recordIndexPending(args.indexPendingDir, path)
      : undefined,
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
}

/** Links the thread locks before any history; null once both homes use the store's lock folder. */
async function shareThreadLocks(
  args: CodexAccountHistoryShareArgs,
  storeLocks: string,
  keptLocks: string,
  onWarning: (error: unknown) => void
): Promise<CodexAccountHistoryShareResult | null> {
  const accountLocks = join(args.accountHome, WRITER_LOCKS)
  // Once linked, both names are one folder: no twin can exist, so there is nothing to hold.
  if (!(await isLinkedDirectory(accountLocks, storeLocks))) {
    try {
      // A held lock file moves by hard link, so its inode keeps guarding the thread.
      const moved = await moveIdleThreadLockFolder(args.accountHome, args.storeHome, () =>
        linkFolderIntoStore(args, WRITER_LOCKS, onWarning)
      )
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
  return null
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
  if (await isSameDirectory(args.accountHome, args.storeHome)) {
    // Linking the store into itself would park its history in a pending folder.
    return 'private'
  }
  if (!(await lstatIfPresent(args.accountHome))) {
    // The account was removed while this pass was queued: linking would create its home again.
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
  const storeLocks = join(args.storeHome, WRITER_LOCKS)
  await Promise.all(
    [WRITER_LOCKS, ...STORE_DIRECTORIES].map((name) => ensureDirectory(join(args.storeHome, name)))
  )
  if (args.platform === 'win32') {
    const refused = await refuseUnreadableJunctions(args, storeLocks)
    if (refused) {
      return refused
    }
  }
  let failed = false
  const onWarning = (error: unknown): void => {
    // A kept conflict is final; anything else left an entry behind for a later pass.
    failed ||= !(error instanceof DirectoryLinkError && error.code === 'retained-conflict')
    args.onWarning(error)
  }
  const lockOutcome = await shareThreadLocks(args, storeLocks, keptLocks, onWarning)
  if (lockOutcome) {
    return lockOutcome
  }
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
    try {
      await linkFolderIntoStore(args, name, onWarning)
    } catch (error) {
      onWarning(error)
    }
  }
  if (!(await isCodexAccountHistoryLinked(args.accountHome, args.storeHome))) {
    return 'private'
  }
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
export async function unshareCodexAccountHistory(args: {
  accountHome: string
  storeHome: string
  platform?: NodeJS.Platform
  onWarning: (error: unknown) => void
}): Promise<boolean> {
  const platform = args.platform ?? process.platform
  let memoriesMigrated = true
  if (!(await isSameDirectory(args.accountHome, args.storeHome))) {
    memoriesMigrated = await migrateStaleMemoriesLinks({
      accountHome: args.accountHome,
      storeHome: args.storeHome,
      platform,
      onWarning: args.onWarning
    })
  }
  let unlinked = false
  let unshareComplete = true
  for (const { name } of await readEntries(args.accountHome)) {
    if (
      !isSharedDirectoryName(name) ||
      // Lock folders stay shared: swapping them could split a live writer's namespace.
      name.endsWith('-locks') ||
      !(await storeLinkState(args.accountHome, args.storeHome, name))
    ) {
      continue
    }
    const link = join(args.accountHome, name)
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
  // Codex can't start on lock folder links it can't use. They go last, so shared history never sits
  // under private locks.
  const locksUsable =
    platform !== 'win32' ||
    (unshareComplete &&
      (await replaceUnreadableLinks(args.accountHome, args.storeHome).catch((error: unknown) => {
        args.onWarning(error)
        return false
      })))
  const pending = join(args.accountHome, UNSHARE_PENDING)
  if (!unlinked && !(await lstatIfPresent(pending))) {
    return memoriesMigrated && unshareComplete && locksUsable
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
  return memoriesMigrated && unshareComplete && locksUsable
}

/** Rollout file names whose rows the store's index still owes. */
export async function listCodexIndexPendingRollouts(pendingDir: string): Promise<string[]> {
  return (await readEntries(pendingDir))
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
}
