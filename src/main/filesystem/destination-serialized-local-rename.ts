import { realpath, rename } from 'node:fs/promises'
import { basename, dirname, normalize } from 'node:path'
import { assertNoClobberRenameDestinationAvailable } from '../../shared/file-write/filesystem-rename-collision'
import { assertWindowsUsableEntryName, isWindowsUnusableEntryName } from './windows-entry-name'
import { windowsFsPath } from '../wsl/filesystem/wsl-unc-drive-fs-path'

// Parent-scoped serialization covers Unicode aliases without guessing filesystem collation.
const pendingRenamesByParent = new Map<string, Promise<void>>()

// New path -> legacy path for renames away from names Windows tools can't open, so Undo can restore them.
const legacyPathByRenamedPath = new Map<string, string>()
const MAX_RECORDED_LEGACY_RENAMES = 100

function isENOENT(error: unknown): boolean {
  return (
    error instanceof Error && 'code' in error && (error as NodeJS.ErrnoException).code === 'ENOENT'
  )
}

/** Canonical parent directory, the lock scope for local mutations that must not interleave. */
export async function serializedParentDirectoryKey(filePath: string): Promise<string> {
  const parentPath = dirname(filePath)
  try {
    return normalize(await realpath(parentPath))
  } catch (error) {
    // Keep missing-parent failures scoped to their destination so unrelated renames can proceed.
    if (isENOENT(error)) {
      return normalize(parentPath)
    }
    throw error
  }
}

function assertRenameDestinationUsable(oldPath: string, newPath: string): void {
  // Moving or re-casing an entry that already has such a name, or undoing a rename away from it, adds no new one.
  const keepsLegacyName =
    basename(oldPath).toLowerCase() === basename(newPath).toLowerCase() &&
    isWindowsUnusableEntryName(oldPath)
  if (keepsLegacyName || legacyPathByRenamedPath.get(oldPath) === newPath) {
    return
  }
  assertWindowsUsableEntryName(newPath)
}

function recordLegacyRename(oldPath: string, newPath: string): void {
  // Carried through later renames so a chain of Undos can still reach the original name.
  const legacyPath = isWindowsUnusableEntryName(oldPath)
    ? oldPath
    : legacyPathByRenamedPath.get(oldPath)
  legacyPathByRenamedPath.delete(oldPath)
  if (legacyPath === undefined || isWindowsUnusableEntryName(newPath)) {
    return
  }
  legacyPathByRenamedPath.set(newPath, legacyPath)
  if (legacyPathByRenamedPath.size > MAX_RECORDED_LEGACY_RENAMES) {
    const oldest = legacyPathByRenamedPath.keys().next().value
    if (oldest !== undefined) {
      legacyPathByRenamedPath.delete(oldest)
    }
  }
}

export async function renameLocalPathSerializedByDestination(
  requestedOldPath: string,
  requestedNewPath: string
): Promise<void> {
  // UNC drive-mount paths open only through their drive paths.
  const oldPath = windowsFsPath(requestedOldPath)
  const newPath = windowsFsPath(requestedNewPath)
  assertRenameDestinationUsable(oldPath, newPath)
  const key = await serializedParentDirectoryKey(newPath)
  const previous = pendingRenamesByParent.get(key) ?? Promise.resolve()
  let release!: () => void
  const current = new Promise<void>((resolve) => {
    release = resolve
  })
  pendingRenamesByParent.set(key, current)

  await previous
  try {
    await assertNoClobberRenameDestinationAvailable(oldPath, newPath)
    await rename(oldPath, newPath)
    recordLegacyRename(oldPath, newPath)
  } finally {
    release()
    if (pendingRenamesByParent.get(key) === current) {
      pendingRenamesByParent.delete(key)
    }
  }
}
