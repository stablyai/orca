import { randomUUID } from 'node:crypto'
import type { Dirent, BigIntStats } from 'node:fs'
import { lstat, rename } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { syncDirectory } from '../../../shared/file-write/sync-directory.ts'
import { recordTemporaryPark, restoreTemporaryPark } from './native-chat-temporary-park-records.ts'
import { openDirectory } from '../../../shared/open-directory.ts'

export type TemporaryScanBudget = {
  check: () => Promise<void>
  incomplete: () => void
}

export function temporaryScanBudget(
  isStopped: () => boolean,
  signal?: AbortSignal,
  onIncomplete?: () => void
): TemporaryScanBudget {
  let visits = 0
  const started = performance.now()
  return {
    incomplete: () => onIncomplete?.(),
    check: async () => {
      signal?.throwIfAborted()
      if (isStopped() || ++visits > 200_000 || performance.now() - started > 30_000) {
        onIncomplete?.()
        throw new Error('Temporary storage scan stopped at its metadata budget')
      }
      if (visits % 128 === 0) {
        await setImmediate()
      }
    }
  }
}

export async function temporaryDirectoryEntries(
  path: string,
  budget: TemporaryScanBudget
): Promise<Dirent[]> {
  await budget.check()
  if (!(await lstat(path)).isDirectory()) {
    return []
  }
  const entries: Dirent[] = []
  for await (const entry of await openDirectory(path)) {
    await budget.check()
    if (entries.length >= 10_000) {
      budget.incomplete()
      throw new Error('Temporary storage directory exceeded its entry limit')
    }
    entries.push(entry)
  }
  return entries
}

export async function temporaryEntryKeptBy(
  path: string,
  cutoff: number,
  budget: TemporaryScanBudget,
  parked = false
): Promise<number | 'git' | 'recovery' | null> {
  const pending = [path]
  for (let current = pending.pop(); current !== undefined; current = pending.pop()) {
    await budget.check()
    const info = await lstat(current)
    const changed = parked && current === path ? info.mtimeMs : Math.max(info.mtimeMs, info.ctimeMs)
    if (changed > cutoff) {
      return changed
    }
    if (info.isDirectory()) {
      const entries = await temporaryDirectoryEntries(current, budget)
      const names = new Set(entries.map((entry) => entry.name))
      if (entries.some((entry) => entry.name.startsWith('.orca-removing-'))) {
        return 'recovery'
      }
      if (
        entries.some((entry) => entry.name.toLowerCase() === '.git') ||
        (names.has('HEAD') && names.has('objects') && (names.has('refs') || names.has('config')))
      ) {
        return 'git'
      }
      for (const entry of entries) {
        if (pending.length >= 10_000) {
          budget.incomplete()
          throw new Error('Temporary storage scan exceeded its pending-entry limit')
        }
        pending.push(join(current, entry.name))
      }
    }
  }
  return null
}

function sameEntry(first: BigIntStats, second: BigIntStats): boolean {
  return (
    first.dev === second.dev &&
    first.ino === second.ino &&
    first.isDirectory() === second.isDirectory() &&
    first.isSymbolicLink() === second.isSymbolicLink()
  )
}

export async function parkTemporaryEntry(
  scopeRoot: string,
  path: string,
  cutoff: number,
  budget: TemporaryScanBudget,
  allowed: (parkedPath?: string) => boolean | Promise<boolean>
): Promise<string | null> {
  const part = relative(scopeRoot, path)
  if (!part || isAbsolute(part) || part === '..' || part.startsWith(`..${sep}`)) {
    return null
  }
  const chain: { path: string; info: BigIntStats }[] = []
  let ancestor = scopeRoot
  for (const segment of ['', ...part.split(sep).slice(0, -1)]) {
    if (segment) {
      ancestor = join(ancestor, segment)
    }
    const info = await lstat(ancestor, { bigint: true })
    if (!info.isDirectory() || info.isSymbolicLink()) {
      return null
    }
    chain.push({ path: ancestor, info })
  }
  const sameChain = async (): Promise<boolean> => {
    for (const entry of chain) {
      if (!sameEntry(entry.info, await lstat(entry.path, { bigint: true }))) {
        return false
      }
    }
    return true
  }
  const original = await lstat(path, { bigint: true })
  if (
    !(await allowed()) ||
    !(await sameChain()) ||
    !sameEntry(original, await lstat(path, { bigint: true }))
  ) {
    return null
  }
  const parked = join(dirname(path), `.orca-removing-${randomUUID()}`)
  const restore = () => restoreTemporaryPark(parked, path)
  await recordTemporaryPark(scopeRoot, path, parked, original, chain.at(-1)!.info)
  await rename(path, parked)
  await syncDirectory(dirname(path))
  try {
    if (
      !(await sameChain()) ||
      !sameEntry(original, await lstat(parked, { bigint: true })) ||
      (await temporaryEntryKeptBy(parked, cutoff, budget, true)) !== null ||
      !(await allowed(parked)) ||
      !(await sameChain()) ||
      !sameEntry(original, await lstat(parked, { bigint: true }))
    ) {
      await restore()
      return null
    }
    return parked
  } catch (error) {
    await restore()
    throw error
  }
}
