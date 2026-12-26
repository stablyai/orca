import { constants } from 'node:fs'
import { lstat, open, rm } from 'node:fs/promises'
import { join } from 'node:path'
import {
  durableWriteTempPath,
  writeFileDurableIfCurrent
} from '../../filesystem/durable-file-write'
import {
  LOCAL_READ_OPEN_FLAGS,
  fileTooLargeError,
  openLocalRegularFile,
  readLocalFileBounded
} from '../../filesystem/local-file-io/local-regular-file-read'
import { openPinnedSubdirectory } from '../../filesystem/pinned-subdirectory'
import { windowsFsPath } from '../../wsl/filesystem/wsl-unc-drive-fs-path'
import { clearStaleAgyOverrideAuthStateAt } from '../acp/agy-acp-auth-state'
import { ANTIGRAVITY_SETTINGS_MAX_BYTES } from './antigravity-cli-settings'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'

/** Bounded, non-symlink comparison against an existing destination regular file. */
async function destinationEqualsBytes(destinationPath: string, expected: Buffer): Promise<boolean> {
  if (process.platform === 'win32') {
    const linkStats = await lstat(destinationPath).catch(() => null)
    if (!linkStats || linkStats.isSymbolicLink() || !linkStats.isFile()) {
      return false
    }
  }
  const flags = LOCAL_READ_OPEN_FLAGS | (constants.O_NOFOLLOW ?? 0)
  const handle = await open(windowsFsPath(destinationPath), flags).catch(() => null)
  if (!handle) {
    return false
  }
  try {
    const stats = await handle.stat()
    if (!stats.isFile() || stats.size !== expected.length) {
      return false
    }
    const existing = await readLocalFileBounded(handle, expected.length, stats.size)
    return existing.equals(expected)
  } catch {
    return false
  } finally {
    await handle.close().catch(() => undefined)
  }
}

/** Removes `<home>/<subDir>/<fileName>` without traversing a symlinked `<home>/<subDir>`. */
export async function removeContainedSubdirectoryFile(
  home: string,
  subDir: string,
  fileName: string,
  assertCurrent?: () => void
): Promise<void> {
  const pinned = await openPinnedSubdirectory(home, [subDir], {
    create: false,
    unlinkSymlink: true
  })
  if (!pinned) {
    return
  }
  try {
    await pinned.assertStillContained()
    assertCurrent?.()
    await rm(join(pinned.dirPath, fileName), { force: true })
  } finally {
    await pinned.close()
  }
}

/** Reads a bounded regular user file; returns null when missing. */
export async function readBoundedUserFile(
  sourcePath: string,
  expected?: { dev: bigint; ino: bigint }
): Promise<Buffer | null> {
  const opened = await openLocalRegularFile(sourcePath).catch((error: unknown) => {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  })
  if (!opened) {
    return null
  }
  try {
    if (expected) {
      const actual = await opened.handle.stat({ bigint: true })
      if (actual.dev !== expected.dev || actual.ino !== expected.ino) {
        throw new Error('Antigravity profile input changed')
      }
    }
    if (opened.stats.size > ANTIGRAVITY_SETTINGS_MAX_BYTES) {
      throw fileTooLargeError(opened.stats.size, ANTIGRAVITY_SETTINGS_MAX_BYTES)
    }
    return await readLocalFileBounded(
      opened.handle,
      ANTIGRAVITY_SETTINGS_MAX_BYTES,
      opened.stats.size
    )
  } finally {
    await opened.handle.close().catch(() => undefined)
  }
}

/** Writes `content` into `<home>/<subDir>/<fileName>` safely within the Orca home if changed. */
export async function writeBoundedUserBytes(
  home: string,
  subDir: string,
  fileName: string,
  content: Buffer,
  assertCurrent?: () => void
): Promise<boolean> {
  const pinned = await openPinnedSubdirectory(home, [subDir], { create: true, unlinkSymlink: true })
  if (!pinned) {
    return false
  }
  try {
    const destinationPath = join(pinned.dirPath, fileName)
    if (await destinationEqualsBytes(destinationPath, content)) {
      return true
    }
    await pinned.assertStillContained()
    await writeFileDurableIfCurrent(
      durableWriteTempPath(destinationPath),
      destinationPath,
      content,
      () => {
        assertCurrent?.()
        return true
      },
      0o600
    )
    return true
  } finally {
    await pinned.close()
  }
}

/** Syncs a bounded user config file into an Orca-owned agy home; removes a stale copy when absent. */
export async function syncBoundedUserFile(
  home: string,
  subDir: string,
  fileName: string,
  sourcePath: string,
  assertCurrent?: () => void
): Promise<boolean> {
  const content = await readBoundedUserFile(sourcePath)
  if (!content) {
    await removeContainedSubdirectoryFile(home, subDir, fileName, assertCurrent)
    return false
  }
  return writeBoundedUserBytes(home, subDir, fileName, content, assertCurrent)
}

/** Clears stale `acp-auth-state.json` inside `<home>/<appDataDir>/cache` without traversing symlinks. */
export async function clearContainedStaleOverrideAuthState(
  home: string,
  appDataDir: string
): Promise<void> {
  const pinnedCache = await openPinnedSubdirectory(home, [appDataDir, 'cache'], {
    create: false
  }).catch(() => null)
  if (!pinnedCache) {
    return
  }
  try {
    await pinnedCache.assertStillContained()
    await clearStaleAgyOverrideAuthStateAt(join(pinnedCache.dirPath, 'acp-auth-state.json'))
  } finally {
    await pinnedCache.close()
  }
}
