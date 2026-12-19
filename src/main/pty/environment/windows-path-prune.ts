import { access } from 'node:fs/promises'
import {
  WINDOWS_PRUNE_NONEXISTENT_THRESHOLD_CHARS,
  isWindowsSystemPathSegment,
  normalizeWindowsPathSegmentKey
} from '../../../shared/shell/launch/windows-path-budget'

const PRUNE_CONCURRENCY = 16
const DEFAULT_PRUNE_TIMEOUT_MS = 1_500
// Probe local drive paths only; never touch UNC shares or device paths during refresh.
const LOCAL_DRIVE_WINDOWS_PATH_RE = /^[a-z]:[\\/]/i
const EMPTY_MISSING_KEYS: ReadonlySet<string> = new Set()

export type PrunedWindowsPathResult = {
  segments: string[]
  missingKeys: ReadonlySet<string>
}

function unquoteSegment(segment: string): string {
  return segment
    .trim()
    .replace(/^"(.*)"$/, '$1')
    .trim()
}

async function defaultCheckDirectory(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch (error) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
    return code !== 'ENOENT' && code !== 'ENOTDIR'
  }
}

function totalSegmentsLength(segments: readonly string[]): number {
  let length = 0
  for (const segment of segments) {
    length += segment.length
  }
  return segments.length > 1 ? length + segments.length - 1 : length
}

/** Asynchronously drops confirmed-missing local drive entries once PATH exceeds the threshold. */
export async function pruneOversizedWindowsPathSegments(
  segments: readonly string[],
  env: NodeJS.ProcessEnv,
  options?: {
    thresholdChars?: number
    timeoutMs?: number
    checkDirectory?: (path: string) => Promise<boolean>
  }
): Promise<PrunedWindowsPathResult> {
  const thresholdChars = options?.thresholdChars ?? WINDOWS_PRUNE_NONEXISTENT_THRESHOLD_CHARS
  if (totalSegmentsLength(segments) <= thresholdChars) {
    return { segments: [...segments], missingKeys: EMPTY_MISSING_KEYS }
  }
  const toCheck = new Map<string, string>()
  for (const segment of segments) {
    const unquoted = unquoteSegment(segment)
    if (
      !unquoted ||
      unquoted.includes('%') ||
      isWindowsSystemPathSegment(unquoted, env) ||
      !LOCAL_DRIVE_WINDOWS_PATH_RE.test(unquoted)
    ) {
      continue
    }
    const key = normalizeWindowsPathSegmentKey(unquoted)
    if (!toCheck.has(key)) {
      toCheck.set(key, unquoted)
    }
  }
  if (toCheck.size === 0) {
    return { segments: [...segments], missingKeys: EMPTY_MISSING_KEYS }
  }
  const checkDirectory = options?.checkDirectory ?? defaultCheckDirectory
  const timeoutMs = options?.timeoutMs ?? DEFAULT_PRUNE_TIMEOUT_MS
  const missing = new Set<string>()
  const entries = [...toCheck.entries()]
  let index = 0
  let budgetExpired = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const workers = Array.from({ length: Math.min(PRUNE_CONCURRENCY, entries.length) }, async () => {
    while (!budgetExpired && index < entries.length) {
      const entry = entries[index++]
      if (!entry) {
        break
      }
      const [key, path] = entry
      const exists = await checkDirectory(path).catch(() => true)
      if (!budgetExpired && !exists) {
        missing.add(key)
      }
    }
  })
  const allProbes = Promise.all(workers).finally(() => {
    if (timer !== undefined) {
      clearTimeout(timer)
    }
  })
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      budgetExpired = true
      resolve()
    }, timeoutMs)
    timer.unref?.()
  })
  await Promise.race([allProbes, timeout])
  const confirmedMissing = new Set(missing)
  if (confirmedMissing.size === 0) {
    return { segments: [...segments], missingKeys: EMPTY_MISSING_KEYS }
  }
  return {
    segments: segments.filter(
      (segment) => !confirmedMissing.has(normalizeWindowsPathSegmentKey(segment))
    ),
    missingKeys: confirmedMissing
  }
}
