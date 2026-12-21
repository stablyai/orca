import { AsyncLocalStorage } from 'node:async_hooks'
import { resolve } from 'node:path'
import { lock } from '../../../shared/filesystem/file-lock'
import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'

// Defer held locks to Claude; keep the long stale window's refresh timer within setTimeout range.
const NEVER_STALE_MS = 2 ** 30
const LOCK_RETRIES = { retries: 4, factor: 2, minTimeout: 50, maxTimeout: 250 }
// Serialize local updates to avoid exhausting file-lock retries during launch bursts.
const updateQueueByConfigFile = new Map<string, Promise<void>>()
const activeKeys = new AsyncLocalStorage<ReadonlySet<string>>()
const lockKey = (file: string): string =>
  process.platform === 'win32' ? resolve(file).toLowerCase() : resolve(file)

/** Orca's own writers of one Claude config file, one at a time (non-reentrant per key). */
export function runSerializedForClaudeConfig<T>(
  configFile: string,
  run: () => Promise<T>
): Promise<T> {
  const key = lockKey(configFile)
  const held = activeKeys.getStore()
  if (held?.has(key)) {
    return Promise.reject(new Error('Re-entrant Claude config lock call would deadlock'))
  }
  return runKeyedSerializedOperation(updateQueueByConfigFile, key, () =>
    activeKeys.run(new Set([...(held ?? []), key]), run)
  )
}

/** The lock Claude Code itself takes on its config. */
function lockClaudeConfig(configFile: string): Promise<() => Promise<void>> {
  return lock(configFile, {
    // Claude locks the literal path, even for symlinked configs.
    lockfilePath: `${configFile}.lock`,
    realpath: false,
    stale: NEVER_STALE_MS,
    retries: LOCK_RETRIES,
    onCompromised: () => {}
  })
}

/** Runs `edit` under Claude's lock only; call within runSerializedForClaudeConfig. */
export async function underClaudeConfigLock<T>(
  configFile: string,
  edit: () => Promise<T>
): Promise<T | 'locked'> {
  let release: () => Promise<void>
  try {
    release = await lockClaudeConfig(configFile)
  } catch {
    return 'locked'
  }
  try {
    return await edit()
  } finally {
    await release().catch(() => {})
  }
}

/**
 * Runs `edit` (read through publish) under Claude's lock and Orca's queue for the file, for writers
 * that splice the text instead of rewriting the whole object.
 */
export function withClaudeGlobalConfigLock<T>(
  configFile: string,
  edit: () => Promise<T>
): Promise<T | 'locked'> {
  return runSerializedForClaudeConfig(configFile, () => underClaudeConfigLock(configFile, edit))
}

/** Acquire primary (`.claude.json`) strictly before legacy (`.config.json`). */
export function withClaudeGlobalConfigLocks<T>(
  primaryFile: string,
  legacyFile: string,
  edit: () => Promise<T>
): Promise<T | 'locked'> {
  if (lockKey(primaryFile) === lockKey(legacyFile)) {
    return withClaudeGlobalConfigLock(primaryFile, edit)
  }
  return withClaudeGlobalConfigLock(primaryFile, () => withClaudeGlobalConfigLock(legacyFile, edit))
}
