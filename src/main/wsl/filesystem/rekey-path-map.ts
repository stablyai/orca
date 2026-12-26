/** Where the re-key of a project's saved state sends each path that names one of its folders. */
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import {
  toWindowsWslUncPath,
  wslUncDrivePathToWindows
} from '../../../shared/file-access/wsl-paths'
import {
  movedFolderInDistro,
  movedFolderPath,
  movedFolderUrl,
  movedWorktreePath,
  type MovedFolders
} from '../../../shared/wsl-move/moved-folder-path'
import type { OrcadMigrationPathRewriter } from '../../persistence/migrating-orcad-catalog/path-rewrite/orcad-migration-path-rewrite'

export type RekeyPathMap = {
  /** A path inside an id whose owner is in scope. */
  owned: OrcadMigrationPathRewriter
  /** A path or file URL that names no owner. */
  bare: (value: string) => string
  /** A path as the distro names it, for a field that can hold no other host's. `drive`: as `C:\…`. */
  inDistro?: (value: string, form?: 'drive') => string
}

/** The distro's `/mnt/<x>` folders as drive paths; a bare path only at or under one of `folders`. */
export function windowsDrivePathMap(distro: string, folders: readonly string[]): RekeyPathMap {
  const fileUrl = new RegExp(
    `^file://(?:wsl\\.localhost|wsl\\$)/${escapeRegExp(distro)}(/mnt/[a-z](?:/[^?#]*)?)([?#].*)?$`,
    'i'
  )
  const comparisonForm = new RegExp(
    `^//wsl/${escapeRegExp(distro.toLowerCase())}/mnt/([a-z])(/[\\s\\S]*)?$`
  )
  const roots = folders.flatMap((root) => {
    const drive = wslUncDrivePathToWindows(root, distro)
    return drive ? [normalizeRuntimePathForComparison(drive)] : []
  })
  const inRoot = (drivePath: string): boolean => {
    const comparable = normalizeRuntimePathForComparison(drivePath)
    return roots.some(
      (root) => comparable === root || comparable.startsWith(root.endsWith('/') ? root : `${root}/`)
    )
  }
  const fileUrlDrivePath = (
    value: string
  ): { drive: string; tail: string; extra: string } | null => {
    const match = fileUrl.exec(value)
    if (!match) {
      return null
    }
    const linux = safeDecode(match[1])
    const drive = linux
      ? wslUncDrivePathToWindows(`//wsl.localhost/${distro}${linux}`, distro)
      : null
    if (!drive) {
      return null
    }
    // `/mnt/c/x` → `C:/x`, keeping the URL's own encoding of the tail.
    const tail = match[1].slice('/mnt/c'.length)
    return { drive, tail, extra: match[2] ?? '' }
  }
  // Any drive path of the distro: an id's owner was checked first.
  const owned: OrcadMigrationPathRewriter = {
    path: (value, form) => {
      if (form === 'relative') {
        return value
      }
      if (form === 'url') {
        const parsed = fileUrlDrivePath(value)
        return parsed
          ? `file:///${parsed.drive.slice(0, 2)}${parsed.tail || '/'}${parsed.extra}`
          : value
      }
      return wslUncDrivePathToWindows(value, distro) ?? value
    }
  }
  const bare = (value: string): string => {
    if (/^file:/i.test(value)) {
      const parsed = fileUrlDrivePath(value)
      return parsed && inRoot(parsed.drive) ? owned.path(value, 'url') : value
    }
    const comparison = comparisonForm.exec(value)
    if (comparison) {
      const mapped = `${comparison[1]}:${comparison[2] ?? '/'}`
      return inRoot(mapped) ? mapped : value
    }
    const mapped = wslUncDrivePathToWindows(value, distro)
    return mapped && inRoot(mapped) ? mapped : value
  }
  return { owned, bare }
}

/** Folders that moved elsewhere; every other path stays. */
export function movedFolderPathMap(folders: MovedFolders): RekeyPathMap {
  const path = (value: string): string => movedFolderPath(value, folders) ?? value
  const url = (value: string): string => movedFolderUrl(value, folders) ?? value
  return {
    owned: {
      path: (value, form) =>
        form === 'relative' ? value : form === 'url' ? url(value) : path(value),
      worktree: (value) => movedWorktreePath(value, folders) ?? value
    },
    inDistro: (value, form) =>
      form === 'drive' && value.startsWith('/')
        ? path(toWindowsWslUncPath(value, folders.distro))
        : (movedFolderInDistro(value, folders) ?? value),
    bare: (value) => (/^file:/i.test(value) ? url(value) : path(value))
  }
}

function safeDecode(value: string): string | null {
  try {
    return decodeURIComponent(value)
  } catch {
    return null
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
