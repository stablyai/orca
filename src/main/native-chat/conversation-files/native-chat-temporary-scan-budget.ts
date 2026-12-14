import type { Dirent } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { setImmediate } from 'node:timers/promises'
import { openDirectory } from '../../../shared/open-directory.ts'

export function rotateTemporaryFolders(entries: Dirent[], after?: string): void {
  entries.sort((a, b) => a.name.localeCompare(b.name))
  if (after) {
    const next = entries.findIndex((entry) => entry.name.localeCompare(after) > 0)
    if (next > 0) {
      entries.push(...entries.splice(0, next))
    }
  }
}

export type TemporaryScanBudget = {
  check: () => Promise<void>
  incomplete: () => void
  pause?: () => () => void
}

export function temporaryScanBudget(
  isStopped: () => boolean,
  signal?: AbortSignal,
  onIncomplete?: () => void
): TemporaryScanBudget {
  let visits = 0
  let pausedMs = 0
  const started = performance.now()
  return {
    incomplete: () => onIncomplete?.(),
    pause: () => {
      const pausedAt = performance.now()
      let resumed = false
      return () => {
        if (!resumed) {
          resumed = true
          pausedMs += performance.now() - pausedAt
        }
      }
    },
    check: async () => {
      signal?.throwIfAborted()
      if (isStopped() || ++visits > 200_000 || performance.now() - started - pausedMs > 30_000) {
        onIncomplete?.()
        throw new Error('Temporary storage scan stopped at its metadata budget')
      }
      if (visits % 128 === 0) {
        await setImmediate()
      }
    }
  }
}

export async function* publishTemporaryScanEntry<T>(
  budget: TemporaryScanBudget,
  entry: T
): AsyncGenerator<T> {
  const resume = budget.pause?.()
  try {
    yield entry
  } finally {
    resume?.()
  }
}

export async function temporaryDirectoryEntries(
  path: string,
  budget: TemporaryScanBudget,
  markersOnly = false
): Promise<Dirent[]> {
  await budget.check()
  if (!(await lstat(path)).isDirectory()) {
    return []
  }
  const entries: Dirent[] = []
  let examined = 0
  for await (const entry of await openDirectory(path)) {
    if (++examined % 128 === 0) {
      await budget.check()
    }
    if (
      markersOnly &&
      !entry.isDirectory() &&
      !['.git', 'head', 'config'].includes(entry.name.toLowerCase()) &&
      !entry.name.startsWith('.orca-removing-')
    ) {
      continue
    }
    if (!markersOnly) {
      await budget.check()
    }
    if (entries.length >= 10_000) {
      budget.incomplete()
      throw new Error('Temporary storage directory exceeded its entry limit')
    }
    entries.push(entry)
  }
  return entries
}
