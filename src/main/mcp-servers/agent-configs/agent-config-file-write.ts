// Publishing an edited agent config (or deleting one) without blocking the thread: only while the
// file still holds the bytes the edit was made from, after keeping those bytes, unless blank, in a
// rolling `.bak`.
// The agent or an editor can save at any moment, so the file is taken aside before its last check and
// the edit goes in only where no newer save took the name: a save that lands meanwhile is kept.
// (atomic-file-publication's guarded write is synchronous and repairs folder ACLs, which suits
// Orca's own folders, not the user's home.)
import { randomUUID } from 'node:crypto'
import { chmod, copyFile, link, open, readFile, rm, stat, writeFile } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { renameFileWithWindowsRetryAsync } from '../../../shared/file-write/windows-retry-file-operations'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { errnoCodeOrUnknown } from '../../../shared/errors/errno-code'
import { isBlankFileContent } from '../../../shared/file-content/blank-file-content'
import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import { isHardLinkUnsupported } from '../../filesystem/hard-link-unsupported-error'
import { linkWithoutReplacing } from '../../filesystem/link-without-replacing'
import { isReplaceableReadOnlyBackup } from '../../filesystem/rolling-file-backup'
import {
  heldPathForTarget,
  newHeldPathOf,
  recoverStaleHeldConfigs,
  restoreHeldAgentConfigAt
} from './agent-config-held-recovery'
import { lstatIfPresent, publishedPath } from './agent-config-published-path'

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function checkBackupPath(backup: string) {
  const previous = await lstatIfPresent(backup)
  if (previous?.isSymbolicLink()) {
    throw new Error(`Refusing to overwrite symlinked backup: ${backup}`)
  }
  return previous
}

/** Moves `source` over a backup, never through a symlinked one. */
async function replaceBackup(source: string, backup: string): Promise<void> {
  const previous = await checkBackupPath(backup)
  if (process.platform === 'win32') {
    // copyFile keeps a read-only attribute, and Windows refuses to rename over a read-only file.
    await chmod(source, 0o666)
    if (isReplaceableReadOnlyBackup(previous)) {
      await chmod(backup, 0o666)
    }
  }
  await renameFileWithWindowsRetryAsync(source, backup)
}

async function writeConfigTemp(path: string, contents: string, mode: number): Promise<void> {
  await writeFile(path, contents, { mode, flag: 'wx', flush: true })
  // Keep the config's permissions even when the process umask is more restrictive.
  if (process.platform !== 'win32') {
    await chmod(path, mode)
  }
}

/**
 * Refuses a drive with no hard links (FAT/exFAT, \\wsl$): nothing there publishes without
 * possibly replacing a newer save, so the config is never taken aside on it.
 */
async function assertHardLinks(target: string): Promise<void> {
  const probe = `${target}.${randomUUID()}.link-probe`
  try {
    await link(target, probe)
  } catch (error) {
    if (isHardLinkUnsupported(error)) {
      throw Object.assign(new Error(`Orca can't edit ${target} safely on this drive`), {
        code: errnoCodeOrUnknown(error)
      })
    }
    throw error
  } finally {
    await rm(probe, { force: true }).catch(() => {})
  }
}

// One read or publish of a config at a time in this process, so none sees it while it's held.
const configQueues = new Map<string, Promise<void>>()
const oneAtATime = <T>(target: string, run: () => Promise<T>): Promise<T> =>
  runKeyedSerializedOperation(configQueues, target, run)

/** The file's text (BOM kept), or null when it is definitely absent. */
export async function readAgentConfigText(
  path: string,
  { recoverHeld = true }: { recoverHeld?: boolean } = {}
): Promise<string | null> {
  const target = await publishedPath(path)
  return oneAtATime(target, async () => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await readFile(path, 'utf8')
      } catch (error) {
        if (!isDefinitiveAbsence(error)) {
          throw error
        }
        if (!recoverHeld) {
          return null
        }
        // Only scan for stale or live foreign holds when the file is absent on disk.
        const { recovered, liveForeignHold } = await recoverStaleHeldConfigs(target)
        if (recovered) {
          continue
        }
        if (!liveForeignHold) {
          return null
        }
        if (attempt >= 5) {
          throw new Error(`${target} is currently being updated by another Orca instance`)
        }
        await pause(20)
      }
    }
  })
}

/** The rolling `.bak` beside `path`'s published target; null when absent, symlinked or blank. */
export async function readAgentConfigBackupText(path: string): Promise<string | null> {
  const backup = `${await publishedPath(path)}.bak`
  if ((await lstatIfPresent(backup))?.isSymbolicLink()) {
    return null
  }
  try {
    const text = await readFile(backup, 'utf8')
    return isBlankFileContent(text) ? null : text
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}

/**
 * Runs `publish` with the config at `target` held aside, once its bytes are still `computedFrom`;
 * false when they aren't (put back) or when a newer file took the name meanwhile (it stays).
 * Caller must hold `oneAtATime(target)`.
 */
async function withConfigHeldUnlocked(
  target: string,
  computedFrom: string,
  publish: () => Promise<boolean>
): Promise<boolean> {
  const held = newHeldPathOf(target)
  try {
    await assertHardLinks(target)
    await renameFileWithWindowsRetryAsync(target, held)
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return false
    }
    throw error
  }
  let published = false
  try {
    if ((await readFile(held)).equals(Buffer.from(computedFrom))) {
      published = await publish()
    }
    return published
  } finally {
    // Published (or deleted on purpose): the held bytes are the `.bak` already. Else they go back.
    await (published
      ? rm(held, { force: true }).catch(() => {})
      : restoreHeldAgentConfigAt(held, target))
  }
}

/** Caller must hold `oneAtATime(target)`. */
async function writeAgentConfigIfUnchangedUnlocked(
  target: string,
  contents: string,
  computedFrom: string,
  keepMoveBackup = false
): Promise<boolean> {
  await recoverStaleHeldConfigs(target)
  let mode: number
  try {
    mode = (await stat(target)).mode & 0o777
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return false
    }
    throw error
  }
  const temp = `${target}.${randomUUID()}.tmp`
  const backupTemp = `${target}.bak.${randomUUID()}.tmp`
  try {
    await writeConfigTemp(temp, contents, mode)
    try {
      await copyFile(target, backupTemp)
      // A save that lands while the copy is made keeps the previous backup and refuses the edit.
      if ((await readFile(target, 'utf8')) !== computedFrom) {
        return false
      }
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        return false
      }
      throw error
    }
    // A blank file (empty, whitespace or a crash's NULs, #18766) never replaces the last good backup.
    const hasContent = !isBlankFileContent(computedFrom)
    if (hasContent) {
      await replaceBackup(backupTemp, `${target}.bak`)
    }
    // The bridge sync immediately following Move rolls the ordinary .bak again.
    const moveBackup = keepMoveBackup && hasContent ? `${target}.orca-move.bak` : null
    if (moveBackup) {
      await checkBackupPath(moveBackup)
      await writeConfigTemp(backupTemp, computedFrom, mode)
    }
    const published = await withConfigHeldUnlocked(target, computedFrom, () =>
      linkWithoutReplacing(temp, target)
    )
    if (published && moveBackup) {
      await replaceBackup(backupTemp, moveBackup)
    }
    return published
  } finally {
    // Best effort: a Windows scanner holding the published file's second name must not fail it.
    await Promise.all([temp, backupTemp].map((file) => rm(file, { force: true }).catch(() => {})))
  }
}

/**
 * Replaces `path` (a dotfile symlink's target) with `contents`; false, writing nothing, when the
 * file no longer holds `computedFrom`, so the caller redoes its edit on the newer save.
 */
export async function writeAgentConfigIfUnchanged(
  path: string,
  contents: string,
  computedFrom: string,
  { keepMoveBackup = false }: { keepMoveBackup?: boolean } = {}
): Promise<boolean> {
  const target = await publishedPath(path)
  return oneAtATime(target, () =>
    writeAgentConfigIfUnchangedUnlocked(target, contents, computedFrom, keepMoveBackup)
  )
}

/** A drive with no hard links: an exclusive create, removed again if writing it fails. */
async function createAgentConfigWithoutLink(target: string, contents: string): Promise<boolean> {
  let handle: FileHandle
  try {
    handle = await open(target, 'wx', 0o600)
  } catch (error) {
    if (errnoCodeOrUnknown(error) === 'EEXIST') {
      return false
    }
    throw error
  }
  let written = false
  try {
    await handle.writeFile(contents)
    await handle.sync()
    written = true
  } finally {
    await handle.close().catch(() => {})
    if (!written) {
      await rm(target, { force: true }).catch(() => {})
    }
  }
  return true
}

/**
 * Creates `path` (a dotfile symlink's target) holding `contents`, whole or not at all; false when
 * a file took the name first, which is never replaced.
 */
export async function createAgentConfig(path: string, contents: string): Promise<boolean> {
  const target = await publishedPath(path)
  return oneAtATime(target, async () => {
    const temp = `${target}.${randomUUID()}.tmp`
    try {
      // Agent configs can hold tokens.
      await writeFile(temp, contents, { mode: 0o600, flag: 'wx', flush: true })
      try {
        return await linkWithoutReplacing(temp, target)
      } catch (error) {
        if (!isHardLinkUnsupported(error)) {
          throw error
        }
      }
      return await createAgentConfigWithoutLink(target, contents)
    } finally {
      await rm(temp, { force: true }).catch(() => {})
    }
  })
}

export type AgentConfigRemoval = {
  /** Where this Orca holds the file while comparing it; two Orcas never share one. */
  held: string
  /** The emptied text, which needs no write; on a drive without hard links (where a held file
   *  can't go back safely) any other text is refused like every edit there. */
  emptyText: string
}

/**
 * Deletes `path` (a dotfile symlink's target) only while it holds `computedFrom`; false otherwise,
 * or when a file is saved there meanwhile. The async form of `removeFileAtomicallyIfUnchanged`:
 * the file is moved to `held` before the compare, so a save landing at any moment is either the
 * one compared (and put back without replacing anything) or a new file at `target` that is never
 * touched.
 */
export async function removeAgentConfigIfUnchanged(
  path: string,
  computedFrom: string,
  { held, emptyText }: AgentConfigRemoval
): Promise<boolean> {
  const target = await publishedPath(path)
  const targetHeld = heldPathForTarget(held, path, target)
  return oneAtATime(target, async () => {
    await recoverStaleHeldConfigs(target)
    await restoreHeldAgentConfigAt(targetHeld, target)
    const probe = `${target}.${randomUUID()}.link-probe`
    try {
      await link(target, probe)
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        return false
      }
      if (!isHardLinkUnsupported(error)) {
        throw error
      }
      return (
        computedFrom === emptyText ||
        (await writeAgentConfigIfUnchangedUnlocked(target, emptyText, computedFrom))
      )
    } finally {
      await rm(probe, { force: true }).catch(() => {})
    }
    try {
      await renameFileWithWindowsRetryAsync(target, targetHeld)
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        return false
      }
      throw error
    }
    let matched = false
    try {
      matched = (await readFile(targetHeld, 'utf8')) === computedFrom
      if (matched) {
        // A failure here leaves it held for the next restore.
        await rm(targetHeld, { force: true })
      }
    } finally {
      if (!matched) {
        await restoreHeldAgentConfigAt(targetHeld, target)
      }
    }
    return matched && (await lstatIfPresent(target)) === null
  })
}

/**
 * Puts a file a stopped removal left held back at `path` (a dotfile symlink's target), never over
 * a newer save there; that one stays and the held bytes are kept beside it as
 * `<target>.orca-kept-<content hash>`, as the guarded sync helpers keep theirs. Throws, leaving it
 * held for the next try, when neither name is free.
 */
export async function restoreHeldAgentConfig(held: string, path: string): Promise<void> {
  const target = await publishedPath(path)
  const targetHeld = heldPathForTarget(held, path, target)
  await oneAtATime(target, async () => {
    await restoreHeldAgentConfigAt(targetHeld, target)
    if (targetHeld !== held) {
      await restoreHeldAgentConfigAt(held, target)
    }
  })
}
