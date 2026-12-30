import {
  rethrowFileWriteError,
  tagFileWriteStep,
  type FileWriteStep
} from '../../../filesystem/file-write-error'
import {
  readObservedFileSync as readFileSync,
  observeFilePublication
} from '../../../filesystem/file-content-observation'
import { mkdirSync, statSync, writeFileSync, chmodSync, unlinkSync } from 'node:fs'

import { dirname, join } from 'node:path'

import { randomUUID } from 'node:crypto'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { renameFileWithWindowsRetry } from '../../../../shared/file-write/windows-retry-file-operations'
import { resolveHooksJsonWritePath } from './hook-config-write-path'
import { publishFileWithoutOverwrite } from '../../../filesystem/atomic-file-publication'
import { isHardLinkUnsupported } from '../../../filesystem/hard-link-unsupported-error'
import { isPermissionError } from '../../../filesystem/permission-errors'
import { stageRollingFileBackup } from '../../../filesystem/rolling-file-backup'
import { assertGuardedFileCurrent } from '../../../filesystem/concurrent-file-edit-guard'
import {
  isBlankFileContent,
  isCrashBlankedFileContent
} from '../../../../shared/file-content/blank-file-content'
import type { HooksConfig } from './hook-config-schema'
import {
  stripManagedHookEntries,
  type ManagedCommandPredicate
} from '../commands/managed-hook-command-matching'

/** Null when removal changes nothing, so a missing or user-only file is never written. */
export function withoutManagedHooks(
  config: HooksConfig,
  raw: string | null,
  matches: ManagedCommandPredicate
): HooksConfig | null {
  const hooks = { ...config.hooks }
  return stripManagedHookEntries(hooks, matches) || isCrashBlankedFileContent(raw)
    ? { ...config, hooks }
    : null
}

/** Creating without overwrite needs a hard link, which some filesystems and policies refuse. */
function needsPlainRename(error: unknown): boolean {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
  return (
    isHardLinkUnsupported(error) ||
    isPermissionError(error) ||
    (process.platform === 'win32' && code === 'EBUSY')
  )
}

function makeDirectoryOptions(dirMode?: number): { recursive: true; mode?: number } {
  return dirMode !== undefined ? { recursive: true, mode: dirMode } : { recursive: true }
}

function shouldBackUpExisting(
  backup: boolean | undefined,
  existing: string | null | undefined,
  current: string | null | undefined
): boolean {
  return (
    backup !== false &&
    current !== null &&
    (typeof existing !== 'string' || !isBlankFileContent(existing))
  )
}

/** With `computedFrom` (the text the edit was made from, null for absent), false means the file changed and was kept. */
export function writeHooksJson(
  configPath: string,
  // Fallback serialization accepts provider-specific JSON shapes, including nested hooks.events.
  config: Record<string, unknown>,
  // JSONC callers supply edited text while retaining atomic writes and backups.
  options?: {
    preserveMode?: boolean
    defaultMode?: number
    dirMode?: number
    backup?: boolean
    serialized?: string
    computedFrom?: string | null
    /** Replace a symlink with a file of its own instead of writing to its target. */
    replaceLink?: boolean
  }
): boolean {
  const opts = options ?? {}
  const computedFrom = opts.computedFrom
  const hasComputedFrom = computedFrom !== undefined
  const readRaw = (target: string): string | null | undefined => {
    try {
      return readFileSync(target, 'utf-8')
    } catch (error) {
      return isDefinitiveAbsence(error) ? null : undefined
    }
  }
  let writePath: string
  try {
    writePath = opts.replaceLink ? configPath : resolveHooksJsonWritePath(configPath)
  } catch (error) {
    if (hasComputedFrom && isDefinitiveAbsence(error)) {
      return false
    }
    throw error
  }
  const serialized = opts.serialized ?? `${JSON.stringify(config, null, 2)}\n`
  const existing = readRaw(writePath)
  if (hasComputedFrom && existing !== computedFrom) {
    return false
  }
  // Identical reinstalls must not rotate away the last recoverable backup.
  if (existing === serialized) {
    return true
  }
  // Preserve owner-only permissions: agent configs can contain API keys.
  let existingMode = opts.defaultMode
  if (opts.preserveMode !== false && existing !== null) {
    try {
      existingMode = statSync(writePath).mode & 0o777
    } catch (error) {
      if (hasComputedFrom && isDefinitiveAbsence(error)) {
        return false
      }
      if (!isDefinitiveAbsence(error)) {
        throw error
      }
    }
  }

  const dir = dirname(writePath)
  try {
    mkdirSync(dir, makeDirectoryOptions(opts.dirMode))
  } catch (error) {
    throw tagFileWriteStep(error, 'folder')
  }
  // Unique temp paths isolate concurrent writers and preserve the original on write failure.
  const tmpPath = join(dir, `.${Date.now()}-${randomUUID()}.tmp`)
  const stillCurrent = (): boolean => {
    if (hasComputedFrom && !opts.replaceLink) {
      let currentPath: string
      try {
        currentPath = resolveHooksJsonWritePath(configPath)
      } catch (error) {
        if (isDefinitiveAbsence(error)) {
          return false
        }
        throw error
      }
      if (currentPath !== writePath) {
        return false
      }
    }
    assertGuardedFileCurrent(writePath)
    return !hasComputedFrom || readRaw(writePath) === computedFrom
  }

  let renamed = false
  let backup: ReturnType<typeof stageRollingFileBackup> | null = null
  let step: FileWriteStep | undefined
  try {
    // Windows read-only mode could prevent deleting a failed temporary write.
    const tmpMode = process.platform === 'win32' ? undefined : existingMode
    step = 'temp'
    writeFileSync(tmpPath, serialized, { encoding: 'utf-8', mode: tmpMode, flag: 'wx' })
    if (existingMode !== undefined && process.platform !== 'win32') {
      // Preserve requested permissions even with a stricter process umask.
      chmodSync(tmpPath, existingMode)
    }
    step = undefined
    // A rejected update must not rotate the backup first.
    if (!stillCurrent()) {
      return false
    }
    // Keep one prior version for recovery from a bad merge; any blank file (0-byte, whitespace or
    // a crash's NULs, #18766) never replaces the last good one.
    if (shouldBackUpExisting(opts.backup, existing, readRaw(writePath))) {
      step = 'backup'
      backup = stageRollingFileBackup(writePath, `${writePath}.bak`)
      if (!hasComputedFrom) {
        backup.commit()
        backup = null
      }
      step = undefined
      if (!stillCurrent()) {
        return false
      }
    }
    if (computedFrom === null) {
      try {
        step = 'replace'
        const created = publishFileWithoutOverwrite(tmpPath, writePath, {
          repairWindowsAcl: false
        })
        step = undefined
        if (created) {
          observeFilePublication(writePath, serialized)
        }
        return created
      } catch (error) {
        if (!needsPlainRename(error)) {
          throw error
        }
        step = undefined
      }
    }
    // Checked right before every rename attempt; POSIX rename has no content-compare precondition.
    renamed = renameFileWithWindowsRetry(tmpPath, writePath, () => {
      step = undefined
      const current = stillCurrent()
      if (current) {
        step = 'replace'
      }
      return current
    })
    step = undefined
    if (!renamed) {
      return false
    }
    observeFilePublication(writePath, serialized)
    if (backup) {
      try {
        backup.commit()
        backup = null
      } catch (backupError) {
        console.warn(`[agent-hooks] Failed to rotate backup ${writePath}.bak:`, backupError)
      }
    }
    return true
  } catch (error) {
    return rethrowFileWriteError(step ? tagFileWriteStep(error, step) : error, writePath)
  } finally {
    if (backup) {
      try {
        backup.discard()
      } catch {
        // Best-effort cleanup must not override the write result or skip temp cleanup.
      }
    }
    if (!renamed) {
      try {
        unlinkSync(tmpPath)
      } catch {
        // best effort
      }
    }
  }
}
