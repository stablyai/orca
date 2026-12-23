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
  consumers: number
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

// A retry must wait for file operations already submitted by an abandoned install.
function startMigration(
  stateDirectory: string,
  logger: StructuredAgentSessionLogger,
  previous?: Promise<void>
): ActiveMigration {
  const controller = new AbortController()
  const { signal } = controller
  const promise = Promise.resolve(previous)
    .catch(() => {})
    .then(async () => {
      const root = nativeChatScratchRootFor(stateDirectory)
      for (const [sourceRoot, suffix] of [
        [join(stateDirectory, LEGACY_ROOT_NAME), ''],
        [root, '.expired']
      ] as const) {
        if (signal.aborted) {
          return
        }
        await migrateFolders(sourceRoot, root, suffix, logger, signal)
      }
    })
    .finally(() => {
      if (activeMigrations.get(stateDirectory)?.controller === controller) {
        activeMigrations.delete(stateDirectory)
      }
    })
  const migration = { controller, consumers: 0, promise }
  activeMigrations.set(stateDirectory, migration)
  return migration
}

/** Overlapping installs share the migration until the last interested caller cancels. */
export async function migrateLegacyNativeChatVisualsFolders(
  stateDirectory: string,
  logger: StructuredAgentSessionLogger,
  signal?: AbortSignal
): Promise<void> {
  if (signal?.aborted) {
    return
  }
  const current = activeMigrations.get(stateDirectory)
  const migration =
    current && !current.controller.signal.aborted
      ? current
      : startMigration(stateDirectory, logger, current?.promise)
  migration.consumers += 1
  const release = (): void => {
    migration.consumers -= 1
    if (!migration.consumers) {
      migration.controller.abort()
    }
  }
  signal?.addEventListener('abort', release, { once: true })
  try {
    await migration.promise
  } finally {
    signal?.removeEventListener('abort', release)
  }
}

export async function drainLegacyNativeChatVisualsMigrations(): Promise<void> {
  const pending = [...activeMigrations.values()]
  for (const migration of pending) {
    migration.controller.abort()
  }
  await Promise.allSettled(pending.map((migration) => migration.promise))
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
