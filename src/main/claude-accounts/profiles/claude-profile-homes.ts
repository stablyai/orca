import { lstatSync, readdirSync } from 'node:fs'
import { access, lstat, readdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'

/** Exclude linked history directories to avoid reading them twice. */
export function isDirectory(path: string, kind?: 'dir' | 'file' | number): boolean {
  try {
    const info = lstatSync(path)
    return kind === 'file' ? info.isFile() : info.isDirectory()
  } catch {
    return false
  }
}

const activeMarkers = (home: string) => [
  join(dirname(home), 'profile.json'),
  join(home, '.claude.json'),
  join(home, 'settings.json')
]

// Never add an orphan sweep of claude-profiles/*: unregistered folders hold kept conversations.
/** Active managed account homes by default; pass `includeRetained` for history readers. */
export function listClaudeProfileHomes(
  dataRoot: string,
  options?: { includeRetained?: boolean }
): string[] {
  const root = join(dataRoot, 'claude-profiles')
  let ids: string[]
  try {
    ids = readdirSync(root)
  } catch {
    return []
  }
  const includeRetained = options?.includeRetained === true
  return ids
    .map((id) => join(root, id, 'home'))
    .filter((home) => {
      const checks: [string, 'dir' | 'file'][] = includeRetained
        ? [[home, 'dir']]
        : [[home, 'dir'], ...activeMarkers(home).map((m): [string, 'file'] => [m, 'file'])]
      let okDir = false
      let hasMarker = includeRetained
      for (const [target, kind] of checks) {
        if (isDirectory(target, kind)) {
          if (kind === 'dir') {
            okDir = true
          } else {
            hasMarker = true
            break
          }
        } else if (kind === 'dir') {
          return false
        }
      }
      return okDir && hasMarker
    })
}

const MAX_PROFILE_HOME_CONCURRENCY = 8

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = []
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++
      results[index] = await fn(items[index])
    }
  })
  await Promise.all(workers)
  return results
}

async function hasActiveProfileMarkerAsync(home: string): Promise<boolean> {
  for (const marker of activeMarkers(home)) {
    const present = await access(marker).then(
      () => true,
      () => false
    )
    if (present) {
      return true
    }
  }
  return false
}

export async function listClaudeProfileHomesAsync(dataRoot: string): Promise<string[]> {
  const homes = await listClaudeProfileHistoryHomesAsync(dataRoot)
  const kept = await mapWithConcurrency(homes, MAX_PROFILE_HOME_CONCURRENCY, async (home) =>
    (await hasActiveProfileMarkerAsync(home)) ? home : null
  )
  return kept.filter((home) => home !== null)
}

export async function listClaudeProfileHistoryHomesAsync(dataRoot: string): Promise<string[]> {
  const root = join(dataRoot, 'claude-profiles')
  const ids = await readdir(root).catch(() => [])
  const homes = await mapWithConcurrency(ids, MAX_PROFILE_HOME_CONCURRENCY, async (id) => {
    const home = join(root, id, 'home')
    const info = await lstat(home).catch(() => null)
    return info?.isDirectory() ? home : null
  })
  return homes.filter((home) => home !== null)
}
