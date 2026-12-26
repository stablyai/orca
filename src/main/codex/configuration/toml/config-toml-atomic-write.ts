import { rethrowFileWriteError } from '../../../filesystem/file-write-error'
import { randomUUID } from 'node:crypto'
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { dirname, join } from 'node:path'
import { publishFileWithoutOverwrite } from '../../../filesystem/atomic-file-publication'
import { resolvesIntoWslShare } from '../../../wsl/filesystem/wsl-share-path-resolution'
import { renameFileWithWindowsRetry } from '../../../../shared/file-write/windows-retry-file-operations'
import { stageRollingFileBackup } from '../../../filesystem/rolling-file-backup'
import { assertGuardedFileCurrent } from '../../../filesystem/concurrent-file-edit-guard'
import { isHardLinkUnsupported } from '../../../filesystem/hard-link-unsupported-error'
import { isPermissionError } from '../../../filesystem/permission-errors'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import {
  observeFilePublication,
  observedExistsSync as existsSync,
  observeFileReadError,
  observeResolvedFilePath
} from '../../../filesystem/file-content-observation'

/** The file's raw bytes (BOM kept), or null when it is definitely absent. */
export function readRawTomlConfig(configPath: string): string | null {
  try {
    return readFileSync(configPath, 'utf-8')
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}

/**
 * Returns false without publishing when the file no longer holds `computedFrom` (the raw bytes the
 * edit was made from, null for absent), so the caller redoes its edit instead of clobbering a newer save.
 */
export function writeTomlConfigAtomically(
  configPath: string,
  contents: string,
  computedFrom: string | null,
  options: { backup: boolean; refuseWslTarget?: boolean; isCurrent?: () => boolean } = {
    backup: true
  }
): boolean {
  const resolveCurrentWritePath = (): string => resolveTomlWritePath(configPath)
  const writePath = resolveCurrentWritePath()
  const isTargetPermitted = (targetPath: string): boolean =>
    !(options.refuseWslTarget && resolvesIntoWslShare(targetPath)) &&
    (!options.isCurrent || options.isCurrent())
  // The path can become a link into a WSL guest after the caller checked it; the caller retries.
  if (!isTargetPermitted(writePath)) {
    return false
  }
  const directory = dirname(writePath)
  mkdirSync(directory, { recursive: true })
  const temporaryPath = join(directory, `.${Date.now()}-${randomUUID()}.tmp`)
  let renamed = false
  try {
    writeFileSync(temporaryPath, contents, {
      encoding: 'utf-8',
      mode: resolveCodexConfigTomlFileMode(writePath)
    })
    // A checkout can be replaced while the settings read is in flight.
    const stillCurrent = (): boolean => {
      let currentWritePath: string
      try {
        currentWritePath = resolveCurrentWritePath()
      } catch (error) {
        if (isDefinitiveAbsence(error)) {
          return false
        }
        throw error
      }
      if (currentWritePath !== writePath || !isTargetPermitted(currentWritePath)) {
        return false
      }
      assertGuardedFileCurrent(writePath)
      return (
        readRawTomlConfig(writePath) === computedFrom && (!options.isCurrent || options.isCurrent())
      )
    }
    if (!stillCurrent()) {
      return false
    }
    if (options.backup && existsSync(writePath)) {
      // Staged, then rotated only once the file is still current after the copy: a save that lands
      // while the copy is made refuses the update and keeps the previous backup.
      const backup = stageRollingFileBackup(writePath, `${writePath}.bak`)
      let current = false
      try {
        current = stillCurrent()
      } finally {
        if (!current) {
          backup.discard()
        }
      }
      if (!current) {
        return false
      }
      backup.commit()
    }
    if (computedFrom === null) {
      // Publish a fresh config without replacing a file created after the check.
      try {
        if (!publishFileWithoutOverwrite(temporaryPath, writePath, { repairWindowsAcl: false })) {
          return false
        }
        observeFilePublication(writePath, contents)
        return true
      } catch (error) {
        const sharingViolation =
          process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EBUSY'
        if (!isHardLinkUnsupported(error) && !isPermissionError(error) && !sharingViolation) {
          throw error
        }
        // Keep the rename retry for unavailable links and Windows sharing violations.
      }
    }
    renamed = renameFileWithWindowsRetry(temporaryPath, writePath, stillCurrent)
    if (renamed) {
      observeFilePublication(writePath, contents)
    }
    return renamed
  } catch (error) {
    return rethrowFileWriteError(error, writePath)
  } finally {
    if (!renamed) {
      try {
        unlinkSync(temporaryPath)
      } catch {
        // Cleanup failure must not mask the write failure.
      }
    }
  }
}

/** Preserve existing permissions; new configs are owner-only because MCP entries may hold tokens. */
export function resolveCodexConfigTomlFileMode(configPath: string): number {
  try {
    return statSync(configPath).mode & 0o777
  } catch (error) {
    observeFileReadError(configPath, error)
    return 0o600
  }
}

export function resolveTomlWritePath(configPath: string): string {
  let isSymlink = false
  try {
    isSymlink = lstatSync(configPath).isSymbolicLink()
  } catch (error) {
    observeFileReadError(configPath, error)
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error
    }
  }
  // Preserve dotfile symlinks; refuse writes through unresolved dangling links.
  return observeResolvedFilePath(
    'toml-write',
    configPath,
    isSymlink ? realpathSync.native(configPath) : configPath
  )
}
