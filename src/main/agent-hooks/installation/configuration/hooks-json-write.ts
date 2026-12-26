import {
  rethrowFileWriteError,
  tagFileWriteStep,
  type FileWriteStep
} from '../../../filesystem/file-write-error'
import {
  readObservedFileSync as readFileSync,
  observedExistsSync as existsSync,
  observeFilePublication
} from '../../../filesystem/file-content-observation'
import { mkdirSync, statSync, writeFileSync, chmodSync, unlinkSync } from 'node:fs'

import { dirname, join } from 'node:path'

import { randomUUID } from 'node:crypto'
import { renameFileWithWindowsRetry } from '../../../../shared/file-write/windows-retry-file-operations'
import { resolveHooksJsonWritePath } from './hook-config-write-path'
import { writeRollingFileBackup } from '../../../filesystem/rolling-file-backup'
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

export function writeHooksJson(
  configPath: string,
  // Fallback serialization accepts provider-specific JSON shapes, including nested hooks.events.
  config: Record<string, unknown>,
  // JSONC callers supply edited text while retaining atomic writes and backups.
  options?: {
    preserveMode?: boolean
    defaultMode?: number
    serialized?: string
    /** Replace a symlink with a file of its own instead of writing to its target. */
    replaceLink?: boolean
  }
): void {
  const writePath = options?.replaceLink ? configPath : resolveHooksJsonWritePath(configPath)
  const dir = dirname(writePath)
  try {
    mkdirSync(dir, { recursive: true })
  } catch (error) {
    throw tagFileWriteStep(error, 'folder')
  }

  // Unique temp paths isolate concurrent writers and preserve the original on write failure.
  const tmpPath = join(dir, `.${Date.now()}-${randomUUID()}.tmp`)
  const serialized = options?.serialized ?? `${JSON.stringify(config, null, 2)}\n`
  // Preserve owner-only permissions: agent configs can contain API keys.
  const existingMode =
    options?.preserveMode !== false && existsSync(writePath)
      ? statSync(writePath).mode & 0o777
      : options?.defaultMode

  let existing: string | null = null
  if (existsSync(writePath)) {
    try {
      existing = readFileSync(writePath, 'utf-8')
    } catch {
      // Retry through the write path after a failed read.
    }
  }
  // Identical reinstalls must not rotate away the last recoverable backup.
  if (existing === serialized) {
    return
  }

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
    assertGuardedFileCurrent(writePath)
    // Keep one prior version for recovery from a bad merge; any blank file (0-byte, whitespace or
    // a crash's NULs, #18766) never replaces the last good one.
    if (existsSync(writePath) && (existing === null || !isBlankFileContent(existing))) {
      step = 'backup'
      writeRollingFileBackup(writePath, `${writePath}.bak`)
      step = undefined
    }
    renameFileWithWindowsRetry(tmpPath, writePath, () => {
      step = undefined
      assertGuardedFileCurrent(writePath)
      step = 'replace'
      return true
    })
    step = undefined
    observeFilePublication(writePath, serialized)
  } catch (error) {
    rethrowFileWriteError(step ? tagFileWriteStep(error, step) : error, writePath)
  } finally {
    if (existsSync(tmpPath)) {
      try {
        unlinkSync(tmpPath)
      } catch {
        // best effort
      }
    }
  }
}
