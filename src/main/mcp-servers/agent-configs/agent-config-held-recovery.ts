// Per-publish held file naming and crash recovery for agent config edits, ensuring concurrent
// Orca processes never clobber each other's in-flight hold.
import { createHash, randomUUID } from 'node:crypto'
import { link, lstat, readdir, readFile, readlink, rm, symlink } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { errnoCodeOrUnknown } from '../../../shared/errors/errno-code'

const HELD_MARKER = '.orca-publishing'

/** Per-publish held path so concurrent Orca processes never clobber each other's in-flight hold. */
export const newHeldPathOf = (target: string): string =>
  `${target}${HELD_MARKER}.${process.pid}.${randomUUID()}`

/** Maps a path-adjacent held name to sit beside `target` when `path` is a dotfile symlink. */
export const heldPathForTarget = (held: string, path: string, target: string): string =>
  target !== path && held.startsWith(path) ? `${target}${held.slice(path.length)}` : held

function isPidAlive(pid: number): boolean {
  if (pid <= 0) {
    return false
  }
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return errnoCodeOrUnknown(error) !== 'ESRCH'
  }
}

/** False when `to` exists. A symlink stays one: macOS's link() would follow it. */
export async function linkWithoutReplacing(from: string, to: string): Promise<boolean> {
  try {
    await ((await lstat(from)).isSymbolicLink()
      ? symlink(await readlink(from), to)
      : link(from, to))
    return true
  } catch (error) {
    if (errnoCodeOrUnknown(error) === 'EEXIST') {
      return false
    }
    throw error
  }
}

/** Puts a held file back at `target`, or beside it as `<target>.orca-kept-<hash>` if replaced. */
export async function restoreHeldAgentConfigAt(held: string, target: string): Promise<boolean> {
  let bytes: Buffer
  try {
    bytes = await readFile(held)
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return false
    }
    throw error
  }
  const kept = `${target}.orca-kept-${createHash('sha256').update(bytes).digest('hex').slice(0, 16)}`
  for (const dest of [target, kept]) {
    const there = await readFile(dest).catch(() => null)
    if (there?.equals(bytes) || (there === null && (await linkWithoutReplacing(held, dest)))) {
      await rm(held, { force: true })
      if (dest === kept) {
        console.warn('[agent-config] Kept an earlier version beside', target, kept)
      }
      return true
    }
  }
  throw new Error(`Could not put back an earlier version of ${target}`)
}

/**
 * Restores held configs left behind by a crashed Orca publish without touching another live
 * Orca's in-flight hold. Caller must hold `oneAtATime(target)`.
 */
export async function recoverStaleHeldConfigs(
  target: string
): Promise<{ recovered: boolean; liveForeignHold: boolean }> {
  const dir = dirname(target)
  const base = basename(target)
  const legacyName = `${base}${HELD_MARKER}`
  const scopedPrefix = `${legacyName}.`
  let entries: string[]
  try {
    entries = await readdir(dir)
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return { recovered: false, liveForeignHold: false }
    }
    throw error
  }
  const stale: string[] = []
  let liveForeignHold = false
  for (const entry of entries) {
    if (entry === legacyName) {
      stale.push(join(dir, entry))
      continue
    }
    if (!entry.startsWith(scopedPrefix)) {
      continue
    }
    const match = /^(\d+)\./.exec(entry.slice(scopedPrefix.length))
    if (!match) {
      continue
    }
    const pid = Number(match[1])
    if (pid !== process.pid && isPidAlive(pid)) {
      liveForeignHold = true
      continue
    }
    stale.push(join(dir, entry))
  }
  // Never restore a stale hold into a target gap while a live publisher still owns that gap.
  if (liveForeignHold || stale.length === 0) {
    return { recovered: false, liveForeignHold }
  }
  let recovered = false
  for (const held of stale) {
    if (await restoreHeldAgentConfigAt(held, target)) {
      recovered = true
    }
  }
  return { recovered, liveForeignHold: false }
}
