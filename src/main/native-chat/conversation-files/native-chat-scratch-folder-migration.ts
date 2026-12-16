// Saved replies contain only filenames, so pre-rename visuals must move before the host serves reads.
// Conflicting files stay in a recovery subfolder inside the chat's folder, so they live as long as it.

import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, mkdtemp, readdir, rename, rmdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import type { StructuredAgentSessionLogger } from '../agent-session-wire/host/structured-agent-session-logger'
import {
  isNativeChatScratchFolderName,
  nativeChatScratchRootFor
} from './native-chat-scratch-folder'

const LEGACY_ROOT_NAME = 'native-chat-visuals'
const SCOPE = 'nativeChatVisuals.migration'

type ActiveMigration = {
  controller: AbortController
  consumers: Set<symbol>
  promise: Promise<void>
}
const activeMigrations = new Map<string, ActiveMigration>()

type Presence = 'absent' | 'directory' | 'other'

/** Never move into symlinks. */
async function presenceOf(path: string): Promise<Presence> {
  try {
    return (await lstat(path)).isDirectory() ? 'directory' : 'other'
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return 'absent'
    }
    throw error
  }
}

async function removeIfEmpty(path: string): Promise<boolean> {
  try {
    await rmdir(path)
    return true
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined
    if (isDefinitiveAbsence(error)) {
      return true
    }
    if (code === 'ENOTEMPTY' || code === 'EEXIST') {
      return false
    }
    throw error
  }
}

// Import only original names: an alias could take another saved visual's filename.
async function mergeFolder(from: string, to: string, signal: AbortSignal): Promise<void> {
  for (const entry of await readdir(from, { withFileTypes: true })) {
    if (signal.aborted) {
      return
    }
    if (!entry.isFile()) {
      continue
    }
    const source = join(from, entry.name)
    try {
      await copyFile(source, join(to, entry.name), constants.COPYFILE_EXCL)
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {
        continue
      }
      throw error
    }
    if (signal.aborted) {
      return
    }
    await unlink(source)
  }
  if (!signal.aborted && !(await removeIfEmpty(from))) {
    const recovery = await mkdtemp(join(to, '.legacy-visuals-'))
    try {
      if (signal.aborted) {
        return
      }
      await rename(from, join(recovery, 'files'))
    } finally {
      await removeIfEmpty(recovery)
    }
  }
}

export type LegacyNativeChatVisualsMigrationHandle = {
  token: symbol
  promise: Promise<void>
  wasAborted: () => boolean
}

/**
 * Joins or starts the tracked legacy visuals migration for `stateDirectory` under a per-attempt
 * consumer token. Aborting a failed attempt cancels the migration only when no surviving consumer remains.
 */
export function acquireLegacyNativeChatVisualsMigration(
  stateDirectory: string,
  logger: StructuredAgentSessionLogger
): LegacyNativeChatVisualsMigrationHandle {
  const token = Symbol('legacy-visuals-migration-consumer')
  const existing = activeMigrations.get(stateDirectory)
  if (existing && !existing.controller.signal.aborted) {
    existing.consumers.add(token)
    return {
      token,
      promise: existing.promise,
      wasAborted: () => existing.controller.signal.aborted
    }
  }
  const prior = existing?.promise ?? Promise.resolve()
  const controller = new AbortController()
  const entry: ActiveMigration = {
    controller,
    consumers: new Set([token]),
    promise: Promise.resolve()
  }
  entry.promise = prior
    .catch(() => {})
    .then(async () => {
      if (controller.signal.aborted) {
        return
      }
      const root = nativeChatScratchRootFor(stateDirectory)
      for (const [sourceRoot, suffix] of [
        [join(stateDirectory, LEGACY_ROOT_NAME), ''],
        [root, '.expired']
      ] as const) {
        if (controller.signal.aborted) {
          return
        }
        await migrateFolders(sourceRoot, root, suffix, logger, controller.signal)
      }
    })
    .finally(() => {
      if (activeMigrations.get(stateDirectory) === entry) {
        activeMigrations.delete(stateDirectory)
      }
    })
  activeMigrations.set(stateDirectory, entry)
  return {
    token,
    promise: entry.promise,
    wasAborted: () => controller.signal.aborted
  }
}

/** Releases one consumer; aborts and drains only when the last consumer exits. */
export async function releaseLegacyNativeChatVisualsMigration(
  stateDirectory: string,
  token: symbol
): Promise<void> {
  const entry = activeMigrations.get(stateDirectory)
  if (!entry) {
    return
  }
  if (!entry.consumers.delete(token) || entry.consumers.size > 0) {
    return
  }
  entry.controller.abort()
  await entry.promise.catch(() => {})
}

/** Tracks a single install attempt's visuals migration, restarting if an earlier abort hit while it survived. */
export function trackLegacyNativeChatVisualsMigration(
  stateDirectory: string,
  logger: StructuredAgentSessionLogger
): { awaitReady: (isAbandoned: () => boolean) => Promise<void>; release: () => Promise<void> } {
  let handle = acquireLegacyNativeChatVisualsMigration(stateDirectory, logger)
  void handle.promise.catch(() => {})
  return {
    awaitReady: async (isAbandoned) => {
      await handle.promise
      while (!isAbandoned() && handle.wasAborted()) {
        handle = acquireLegacyNativeChatVisualsMigration(stateDirectory, logger)
        await handle.promise
      }
    },
    release: () => releaseLegacyNativeChatVisualsMigration(stateDirectory, handle.token)
  }
}

/** Best effort: failed work stays at its source for the next install to retry. Shares one tracked run per state directory. */
export function migrateLegacyNativeChatVisualsFolders(
  stateDirectory: string,
  logger: StructuredAgentSessionLogger
): Promise<void> {
  return acquireLegacyNativeChatVisualsMigration(stateDirectory, logger).promise
}

/** Unconditionally cancels and drains tracked legacy visuals migration(s) during shutdown. */
export async function drainLegacyNativeChatVisualsMigrations(
  stateDirectory?: string
): Promise<void> {
  const targets =
    stateDirectory !== undefined
      ? [activeMigrations.get(stateDirectory)].filter(
          (entry): entry is ActiveMigration => entry !== undefined
        )
      : [...activeMigrations.values()]
  for (const entry of targets) {
    entry.consumers.clear()
    entry.controller.abort()
  }
  await Promise.allSettled(targets.map((entry) => entry.promise))
}

async function migrateFolders(
  legacyRoot: string,
  root: string,
  suffix: string,
  logger: StructuredAgentSessionLogger,
  signal: AbortSignal
): Promise<void> {
  try {
    if (signal.aborted || (await presenceOf(legacyRoot)) !== 'directory') {
      return
    }
    const folders = (await readdir(legacyRoot, { withFileTypes: true })).filter(
      (entry) =>
        entry.isDirectory() &&
        entry.name.endsWith(suffix) &&
        isNativeChatScratchFolderName(suffix ? entry.name.slice(0, -suffix.length) : entry.name)
    )
    if (signal.aborted) {
      return
    }
    if (folders.length > 0) {
      if ((await presenceOf(root)) === 'other') {
        logger.warn('the chat scratch root is not a directory; pre-rename visuals stay put', {
          scope: SCOPE,
          root
        })
        return
      }
      await mkdir(root, { recursive: true })
    }
    for (const folder of folders) {
      if (signal.aborted) {
        return
      }
      const from = join(legacyRoot, folder.name)
      const to = join(root, suffix ? folder.name.slice(0, -suffix.length) : folder.name)
      try {
        const destination = await presenceOf(to)
        if (signal.aborted) {
          return
        }
        if (destination === 'absent') {
          await rename(from, to)
        } else if (destination === 'directory') {
          await mergeFolder(from, to, signal)
        }
      } catch (error) {
        logger.warn('a pre-rename chat visuals folder could not be moved', {
          scope: SCOPE,
          folder: folder.name,
          error
        })
      }
    }
    if (!signal.aborted && legacyRoot !== root) {
      await removeIfEmpty(legacyRoot)
    }
  } catch (error) {
    logger.warn('pre-rename chat visuals folders could not be moved', { scope: SCOPE, error })
  }
}
