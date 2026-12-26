import type { Dirent } from 'node:fs'
import { realpath, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { renameFileWithWindowsRetryAsync } from '../../../../shared/file-write/windows-retry-file-operations'
import {
  LINKED_MANAGED_HOME_MARKER,
  MANAGED_HOME_MARKER
} from '../../../codex-accounts/managed-homes/host-codex-managed-home-ownership'
import {
  isLinkedDirectory,
  lstatIfPresent,
  MERGE_PENDING_SUFFIX
} from '../../../filesystem/merged-directory-link'
import { parseCodexRolloutThreadId } from '../rollouts/codex-rollout-thread-id'
import { HISTORY_CLEANUP_MANIFEST } from './codex-account-history-cleanup-manifest'
import { readEntries } from './codex-account-history-folder-listing'
import {
  areMergeFoldersSettled,
  isCopiesTrashFolder
} from './codex-account-history-settled-conflicts'
import {
  hasPendingMemoriesMigration,
  isMemoryDirectoryName
} from './codex-account-memories-migration'
import { hasExpectedSharedSqliteHome } from './codex-account-sqlite-home-config'
import { WRITER_LOCKS } from './codex-thread-writer-locks'
import { ensureDirectory } from '../../../filesystem/ensure-directory'

// Created in the store when missing, so a first account still links its history.
export const STORE_DIRECTORIES = ['sessions', 'archived_sessions', 'rollout-migrations']

// Local logs and scratch; per-home process endpoints (a linked daemon socket would attach an
// account to the ~/.codex login's daemon); state keyed to the home's own path (encrypted secrets
// whose keyring passphrase is named from CODEX_HOME, the Windows sandbox setup); resources Orca
// links or copies itself, including the home's own bundled marketplaces inside `.tmp`.
const PRIVATE_DIRECTORIES = new Set([
  'log',
  'tmp',
  '.tmp',
  'app-server-control',
  'app-server-daemon',
  'ipc',
  'secrets',
  '.sandbox',
  '.sandbox-bin',
  '.sandbox-secrets',
  'skills',
  'hooks',
  'plugins',
  'plugin-state',
  'profile-v2',
  'themes',
  'prompts',
  'rules'
])

export const HISTORY_DIRECTORIES = new Set(['sessions', 'archived_sessions'])
// Linked before any history, so a home never writes shared rollouts under private locks.
// Present from the first unlinked folder until the databases moved aside, so a retry finishes.
export const UNSHARE_PENDING = '.orca-unshare-pending'

export function isSharedDirectoryName(name: string): boolean {
  return (
    !PRIVATE_DIRECTORIES.has(name) &&
    !isMemoryDirectoryName(name) &&
    !name.startsWith('.orca') &&
    !name.endsWith(MERGE_PENDING_SUFFIX)
  )
}

/** Every folder of the store or the home is shared; files (login, config, prompt recall) and memories stay. */
export async function sharedDirectoryNames(
  storeHome: string,
  accountHome: string
): Promise<string[]> {
  const names = new Set(STORE_DIRECTORIES)
  for (const home of [storeHome, accountHome]) {
    for (const entry of await readEntries(home)) {
      if (entry.isDirectory()) {
        names.add(entry.name)
      }
    }
  }
  names.delete(WRITER_LOCKS)
  return [...names].filter(isSharedDirectoryName)
}

export async function isSameDirectory(left: string, right: string): Promise<boolean> {
  const resolve = (path: string): Promise<string | null> =>
    realpath(path).catch((error: unknown) => {
      if (isDefinitiveAbsence(error)) {
        return null
      }
      throw error
    })
  const [a, b] = await Promise.all([resolve(left), resolve(right)])
  return a !== null && a === b
}

// Recorded before the move, so a crash mid-move cannot strand a rollout without its marker.
export async function recordIndexPending(pendingDir: string, path: string): Promise<void> {
  const entries = await readEntries(path)
  if (entries.length === 0 && parseCodexRolloutThreadId(path)) {
    await ensureDirectory(pendingDir)
    await writeFile(join(pendingDir, basename(path)), '')
    return
  }
  for (const entry of entries) {
    await recordIndexPending(pendingDir, join(path, entry.name))
  }
}

/** False when the home has no ownership marker; a link must never land in an unowned home. */
export async function markHomeLinked(accountHome: string): Promise<boolean> {
  try {
    await renameFileWithWindowsRetryAsync(
      join(accountHome, MANAGED_HOME_MARKER),
      join(accountHome, LINKED_MANAGED_HOME_MARKER)
    )
    return true
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
  }
  return (await lstatIfPresent(join(accountHome, LINKED_MANAGED_HOME_MARKER)))?.isFile() ?? false
}

export type CodexHistoryFastPathArgs = {
  accountHome: string
  storeHome: string
  sqliteHome: string | null
  platform: NodeJS.Platform
}

/**
 * Cheaply checks whether an account home is already cleanly linked to `storeHome` with no pending
 * merge/unshare/cleanup work (merge folders a recent pass settled hold only kept conflicts) and
 * up-to-date `sqlite_home` config, avoiding lock-probe spawns and merge-folder walks on repeat passes.
 */
export async function isCodexAccountHistoryCleanlyLinked(
  args: CodexHistoryFastPathArgs
): Promise<boolean> {
  if (args.platform === 'win32') {
    const [unlinkedMarker, linkedMarker] = await Promise.all([
      lstatIfPresent(join(args.accountHome, MANAGED_HOME_MARKER)),
      lstatIfPresent(join(args.accountHome, LINKED_MANAGED_HOME_MARKER))
    ])
    if (unlinkedMarker || !linkedMarker?.isFile()) {
      return false
    }
  }

  const [accountEntries, storeEntries] = await Promise.all([
    readEntries(args.accountHome),
    readEntries(args.storeHome)
  ])

  let hasCleanupManifest = false
  const mergeFolders: Dirent[] = []
  for (const entry of accountEntries) {
    if (entry.name === UNSHARE_PENDING) {
      return false
    }
    if (entry.name.endsWith(MERGE_PENDING_SUFFIX) && !isCopiesTrashFolder(entry)) {
      mergeFolders.push(entry)
    }
    if (entry.isFile() && entry.name === HISTORY_CLEANUP_MANIFEST) {
      hasCleanupManifest = true
    }
  }
  if (!hasCleanupManifest) {
    return false
  }
  if (await hasPendingMemoriesMigration(args.accountHome, args.storeHome, accountEntries)) {
    return false
  }
  if (
    mergeFolders.length > 0 &&
    !(await areMergeFoldersSettled(args.accountHome, args.storeHome, mergeFolders))
  ) {
    return false
  }

  const directoriesToCheck = new Set([WRITER_LOCKS, ...STORE_DIRECTORIES])
  for (const entry of [...storeEntries, ...accountEntries]) {
    if (entry.isDirectory() && isSharedDirectoryName(entry.name)) {
      directoriesToCheck.add(entry.name)
    }
  }

  const linked = await Promise.all(
    [...directoriesToCheck].map((name) =>
      // A link this process can't follow is left to the full pass.
      isLinkedDirectory(join(args.accountHome, name), join(args.storeHome, name)).catch(() => false)
    )
  )
  if (!linked.every(Boolean)) {
    return false
  }

  return hasExpectedSharedSqliteHome(args.accountHome, args.sqliteHome)
}
