import {
  readObservedFileSync as readFileSync,
  observedExistsSync as existsSync,
  observeFilePublication
} from '../../../filesystem/file-content-observation'
import { mkdirSync, statSync, writeFileSync, chmodSync, renameSync, unlinkSync } from 'node:fs'

import { dirname, join } from 'node:path'

import { randomUUID } from 'node:crypto'
import { chmod, lstat, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { resolveHooksJsonWritePath } from './hook-config-write-path'
import { writeRollingFileBackup } from '../../../filesystem/rolling-file-backup'
import {
  assertGuardedFileCurrent,
  ConcurrentFileEditError
} from '../../../filesystem/concurrent-file-edit-guard'

export function writeHooksJson(
  configPath: string,
  // Fallback serialization accepts provider-specific JSON shapes, including nested hooks.events.
  config: Record<string, unknown>,
  // JSONC callers supply edited text while retaining atomic writes and backups.
  options?: { preserveMode?: boolean; defaultMode?: number; serialized?: string }
): void {
  const writePath = resolveHooksJsonWritePath(configPath)
  const dir = dirname(writePath)
  mkdirSync(dir, { recursive: true })

  // Unique temp paths isolate concurrent writers and preserve the original on write failure.
  const tmpPath = join(dir, `.${Date.now()}-${randomUUID()}.tmp`)
  const serialized = options?.serialized ?? `${JSON.stringify(config, null, 2)}\n`
  // Preserve owner-only permissions: agent configs can contain API keys.
  const existingMode =
    options?.preserveMode !== false && existsSync(writePath)
      ? statSync(writePath).mode & 0o777
      : options?.defaultMode

  // Identical reinstalls must not rotate away the last recoverable backup.
  if (existsSync(writePath)) {
    try {
      if (readFileSync(writePath, 'utf-8') === serialized) {
        return
      }
    } catch {
      // Retry through the write path after a failed read.
    }
  }

  try {
    // Windows read-only mode could prevent deleting a failed temporary write.
    const tmpMode = process.platform === 'win32' ? undefined : existingMode
    writeFileSync(tmpPath, serialized, { encoding: 'utf-8', mode: tmpMode, flag: 'wx' })
    if (existingMode !== undefined && process.platform !== 'win32') {
      // Preserve requested permissions even with a stricter process umask.
      chmodSync(tmpPath, existingMode)
    }
    // A rejected update must not rotate the backup first.
    assertGuardedFileCurrent(writePath)
    // Keep one prior version for recovery from a bad merge.
    if (existsSync(writePath)) {
      writeRollingFileBackup(writePath, `${writePath}.bak`)
    }
    assertGuardedFileCurrent(writePath)
    renameSync(tmpPath, writePath)
    observeFilePublication(writePath, serialized)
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

export async function writeHooksJsonIfUnchangedAsync(
  configPath: string,
  expectedRaw: string,
  serialized: string
): Promise<void> {
  if (serialized === expectedRaw) {
    return
  }
  const resolvePath = async (): Promise<string> =>
    (await lstat(configPath)).isSymbolicLink() ? await realpath(configPath) : configPath
  const writePath = await resolvePath()
  const assertCurrent = async (): Promise<void> => {
    if (
      (await resolvePath()) !== writePath ||
      (await readFile(writePath, 'utf8')) !== expectedRaw
    ) {
      throw new ConcurrentFileEditError(configPath)
    }
  }
  const publish = async (source: string, target: string): Promise<void> => {
    for (let attempt = 1; ; attempt++) {
      await assertCurrent()
      try {
        await rename(source, target)
        return
      } catch (error) {
        if (
          process.platform !== 'win32' ||
          attempt >= 6 ||
          !(error instanceof Error) ||
          !('code' in error) ||
          !['EPERM', 'EACCES', 'EBUSY'].includes(String(error.code))
        ) {
          throw error
        }
        await delay(attempt * 50)
      }
    }
  }
  const backupPath = `${writePath}.bak`
  const suffix = `.${process.pid}-${randomUUID()}.tmp`
  const tmpPath = `${writePath}${suffix}`
  const backupTempPath = `${backupPath}${suffix}`
  const mode = (await stat(writePath)).mode & 0o777
  const backup = await lstat(backupPath).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return null
    }
    throw error
  })
  if (backup?.isSymbolicLink()) {
    throw new Error(`Refusing to overwrite symlinked backup: ${backupPath}`)
  }
  try {
    await assertCurrent()
    for (const [path, text] of [
      [tmpPath, serialized],
      [backupTempPath, expectedRaw]
    ]) {
      await writeFile(path, text, {
        encoding: 'utf8',
        flag: 'wx',
        mode: process.platform === 'win32' ? undefined : mode
      })
      if (process.platform !== 'win32') {
        await chmod(path, mode)
      }
    }
    await assertCurrent()
    await publish(backupTempPath, backupPath)
    await publish(tmpPath, writePath)
    observeFilePublication(writePath, serialized)
  } finally {
    await Promise.all(
      [tmpPath, backupTempPath].map((path) => rm(path, { force: true }).catch(() => undefined))
    )
  }
}
