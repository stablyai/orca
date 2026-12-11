const TEST_FILE_PATTERN = /(?:^|\/)(?:__tests__|tests?)\/|\.(?:test|spec)\.[^./]+$/i
const DTS_FILE_PATTERN = /\.d\.[cm]?ts$/i

export function scoreCandidateFile(
  candidateRelPath: string,
  currentRelPath: string,
  symbolName: string
): number {
  let score = 0

  const currentParts = currentRelPath.split('/').slice(0, -1)
  const candidateParts = candidateRelPath.split('/')
  const candidateFileName = candidateParts.at(-1) ?? ''
  const candidateDirParts = candidateParts.slice(0, -1)

  let sharedPrefix = 0
  const maxShared = Math.min(currentParts.length, candidateDirParts.length)
  while (
    sharedPrefix < maxShared &&
    currentParts[sharedPrefix] === candidateDirParts[sharedPrefix]
  ) {
    sharedPrefix += 1
  }
  score += sharedPrefix * 10

  const stem = candidateFileName
    .replace(/\.[^.]+$/, '')
    .replace(/[-_]/g, '')
    .toLowerCase()
  const normalizedSymbol = symbolName.replace(/[-_]/g, '').toLowerCase()
  if (stem === normalizedSymbol) {
    score += 100
  } else if (stem.includes(normalizedSymbol) || normalizedSymbol.includes(stem)) {
    score += 25
  }

  if (TEST_FILE_PATTERN.test(candidateRelPath)) {
    score -= 40
  }
  if (DTS_FILE_PATTERN.test(candidateRelPath)) {
    score -= 20
  }
  return score
}

export type TimedCache<V> = {
  get: (key: string) => V | null
  set: (key: string, value: V) => void
  clear: () => void
}

export function createTimedLruCache<V>(maxEntries: number, ttlMs: number): TimedCache<V> {
  const entries = new Map<string, { expiresAt: number; value: V }>()
  return {
    get(key) {
      const entry = entries.get(key)
      if (!entry) {
        return null
      }
      if (entry.expiresAt <= Date.now()) {
        entries.delete(key)
        return null
      }
      return entry.value
    },
    set(key, value) {
      if (entries.size >= maxEntries) {
        const oldestKey = entries.keys().next().value
        if (oldestKey !== undefined) {
          entries.delete(oldestKey)
        }
      }
      entries.set(key, { expiresAt: Date.now() + ttlMs, value })
    },
    clear() {
      entries.clear()
    }
  }
}

export async function mapWithBoundedConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  mapper: (item: T) => Promise<R>
): Promise<R[]> {
  const results = Array.from<R>({ length: items.length })
  let nextIndex = 0
  const workerCount = Math.min(concurrency, items.length)
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < items.length) {
        const index = nextIndex
        nextIndex += 1
        results[index] = await mapper(items[index])
      }
    })
  )
  return results
}
