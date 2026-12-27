import { link, mkdir, readdir, readlink, rename, rm } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { linkCodexRolloutUnlessHeld } from '../rollouts/codex-rollout-deletion-guard'
import { linkCodexSessionFileAsync } from '../rollouts/codex-session-link'
import { settleLegacySessionCopyName } from './codex-legacy-session-copy'
import { legacySessionCopyMarkerPath } from './codex-legacy-session-copy-marker'
import { lstatIfPresent, unlinkIfPresent } from './codex-legacy-session-copy-name-ops'
import { runAloneForCopy } from './codex-legacy-session-copy-turns'

const CASE_INSENSITIVE_FS = process.platform === 'win32' || process.platform === 'darwin'

export function normalizeMarkerName(fileName: string): string {
  const markerName = `${fileName}.json`
  return CASE_INSENSITIVE_FS ? markerName.toLowerCase() : markerName
}

type ManagedEntryKind = 'file' | 'symlink' | 'unknown'

export type ManagedDirectorySnapshot = {
  dirPath: string
  dirExists: boolean
  hardlinksUnsupported: boolean
  // Dirent classifications for the managed folder, or null when readdir failed.
  entries: Map<string, ManagedEntryKind> | null
  // Marker filenames in `.orca-session-copies/<relDir>`, or null when unreadable.
  markerNames: Set<string> | null
}

export type BridgeFileContext = {
  managedHome: string
  sourcePath: string
  targetPath: string
  relativePath: string
  fileName: string
  currentDir: ManagedDirectorySnapshot
  hasMarker: boolean
}

export async function readManagedDirectorySnapshot(
  managedHome: string,
  managedDir: string,
  relativeDir: string,
  hasLegacyCopies: boolean
): Promise<ManagedDirectorySnapshot> {
  let dirExists = false
  let entries: Map<string, ManagedEntryKind> | null = null
  try {
    const dirEntries = await readdir(managedDir, { withFileTypes: true })
    dirExists = true
    entries = new Map(
      dirEntries.map((entry) => [
        entry.name,
        entry.isFile() ? 'file' : entry.isSymbolicLink() ? 'symlink' : 'unknown'
      ])
    )
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      entries = new Map()
    }
  }

  let markerNames: Set<string> | null = null
  if (hasLegacyCopies) {
    const markerDir = join(managedHome, '.orca-session-copies', relativeDir)
    try {
      const names = await readdir(markerDir)
      markerNames = new Set(CASE_INSENSITIVE_FS ? names.map((name) => name.toLowerCase()) : names)
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        markerNames = new Set()
      }
    }
  }

  return { dirPath: managedDir, dirExists, hardlinksUnsupported: false, entries, markerNames }
}

export async function bridgeSystemCodexSessionFile(
  ctx: BridgeFileContext
): Promise<boolean | 'existing'> {
  const entryKind = ctx.currentDir.entries ? ctx.currentDir.entries.get(ctx.fileName) : 'unknown'
  if (entryKind === 'file') {
    return 'existing'
  }
  if (entryKind === 'symlink') {
    if (ctx.currentDir.hardlinksUnsupported) {
      return 'existing'
    }
    return (await replaceSymlinkSessionBridgeWithHardlink(ctx)) || 'existing'
  }
  if (entryKind === 'unknown') {
    const existing = await probeExistingTarget(ctx)
    if (existing !== 'missing') {
      return existing
    }
  }
  // A swap may have stopped with the copy moved aside: linking the source here would hide its bytes.
  if (ctx.hasMarker) {
    const restored = await settleLegacySessionCopyName({
      managedHome: ctx.managedHome,
      relativePath: ctx.relativePath
    }).then(
      () => true,
      (error: unknown) => {
        console.warn('[codex-session-bridge] Could not restore a legacy copy moved aside:', error)
        return false
      }
    )
    if (!restored) {
      return false
    }
    const settled = await probeExistingTarget(ctx)
    if (settled !== 'missing') {
      return settled
    }
  }
  if (!ctx.currentDir.dirExists) {
    await mkdir(ctx.currentDir.dirPath, { recursive: true })
    ctx.currentDir.dirExists = true
  }
  const linked = await linkCodexSessionFileAsync(ctx.sourcePath, ctx.targetPath, {
    hardlinkOnly: false
  })
  if (linked === 'linked') {
    if (ctx.hasMarker) {
      await unlinkIfPresent(legacySessionCopyMarkerPath(ctx.managedHome, ctx.relativePath))
    }
    return true
  }
  if (linked === 'existing') {
    const raced = await probeExistingTarget(ctx)
    return raced === 'missing' ? 'existing' : raced
  }
  return false
}

async function probeExistingTarget(
  ctx: BridgeFileContext
): Promise<boolean | 'existing' | 'missing'> {
  let targetStat
  try {
    targetStat = await lstatIfPresent(ctx.targetPath)
  } catch (error) {
    console.warn(
      '[codex-session-bridge] Failed to inspect Codex session target:',
      ctx.targetPath,
      error
    )
    return false
  }
  if (!targetStat) {
    return 'missing'
  }
  if (
    targetStat.isSymbolicLink() &&
    !ctx.currentDir.hardlinksUnsupported &&
    (await replaceSymlinkSessionBridgeWithHardlink(ctx))
  ) {
    return true
  }
  return 'existing'
}

async function replaceSymlinkSessionBridgeWithHardlink(ctx: BridgeFileContext): Promise<boolean> {
  let replaced = false
  // Serialize with legacy-copy settle/swap so the win32 rm->rename gap cannot interleave.
  await runAloneForCopy(ctx.targetPath, 'settle', async () => {
    replaced = await replaceSymlinkWithHardlinkLocked(ctx)
    return 'none'
  })
  return replaced
}

async function replaceSymlinkWithHardlinkLocked(ctx: BridgeFileContext): Promise<boolean> {
  try {
    let linkTarget: string
    try {
      linkTarget = await readlink(ctx.targetPath)
    } catch (error) {
      const code = errorCode(error)
      if (code === 'EINVAL' || code === 'ENOENT' || code === 'ENOTDIR') {
        return false
      }
      throw error
    }
    const absoluteTarget = isAbsolute(linkTarget)
      ? linkTarget
      : join(dirname(ctx.targetPath), linkTarget)
    if (absoluteTarget !== ctx.sourcePath) {
      return false
    }

    const replacementPath = `${ctx.targetPath}.orca-link-${process.pid}-${Date.now()}`
    const outcome = await linkCodexRolloutUnlessHeld(ctx.sourcePath, async () => {
      let replacementCreated = false
      try {
        await link(ctx.sourcePath, replacementPath)
        replacementCreated = true
        if (process.platform === 'win32') {
          await rm(ctx.targetPath, { force: true })
        }
        await rename(replacementPath, ctx.targetPath)
        // POSIX rename is a no-op when both names already point to the same inode.
        await unlinkIfPresent(replacementPath)
        replacementCreated = false
        return 'replaced' as const
      } catch (error) {
        if (!replacementCreated) {
          if (isUnsupportedHardlinkError(error)) {
            ctx.currentDir.hardlinksUnsupported = true
          }
          return 'skipped' as const
        }
        await rm(replacementPath, { force: true }).catch(() => undefined)
        throw error
      }
    })
    if (outcome !== 'replaced') {
      return false
    }
    if (ctx.hasMarker) {
      await unlinkIfPresent(legacySessionCopyMarkerPath(ctx.managedHome, ctx.relativePath))
    }
    return true
  } catch (error) {
    console.warn(
      '[codex-session-bridge] Failed to replace symlinked Codex session bridge:',
      ctx.sourcePath,
      error
    )
  }
  return false
}

function errorCode(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
}

function isUnsupportedHardlinkError(error: unknown): boolean {
  const code = errorCode(error)
  return code === 'EXDEV' || code === 'ENOTSUP' || code === 'EOPNOTSUPP' || code === 'ENOSYS'
}
