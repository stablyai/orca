import {
  expandWindowsEnvironmentVariables,
  expandWindowsPathEnvironmentVariables
} from '../../../shared/shell/launch/windows-environment-expansion'

export function resolvePathEnvKey(
  env: NodeJS.ProcessEnv | Record<string, string | undefined>,
  platform: NodeJS.Platform,
  hostEnv: NodeJS.ProcessEnv = process.env
): string {
  if (platform !== 'win32') {
    return 'PATH'
  }
  // Match the daemon env-block spelling so merging cannot resurrect a shadow PATH key.
  return firstWindowsPathEnvKey(env) ?? firstWindowsPathEnvKey(hostEnv) ?? 'Path'
}

// Object order preserves the first case-insensitive Win32 env-block match.
function firstWindowsPathEnvKey(
  env: NodeJS.ProcessEnv | Record<string, string | undefined>
): string | undefined {
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === 'path' && env[key] !== undefined) {
      return key
    }
  }
  return undefined
}

function normalizeSegmentKey(segment: string): string {
  const trimmed = segment.replace(/[\\/]+$/, '')
  // Preserve a root separator: C: is drive-relative, unlike C:\.
  return (/^[a-z]:$/i.test(trimmed) && trimmed !== segment ? `${trimmed}\\` : trimmed).toLowerCase()
}

function dedupeSegments(segments: string[]): string[] {
  const seen = new Set<string>()
  return segments.filter((segment) => {
    const key = normalizeSegmentKey(segment)
    if (seen.has(key)) {
      return false
    }
    seen.add(key)
    return true
  })
}

function splitPathSegments(pathValue: string, pathDelimiter: string): string[] {
  return pathValue
    .split(pathDelimiter)
    .map((segment) => segment.trim())
    .filter(Boolean)
}

export function mergeWindowsPathSegments(
  env: NodeJS.ProcessEnv,
  persistedSegments: string[],
  platform: NodeJS.Platform,
  sourceEnv: NodeJS.ProcessEnv
): void {
  expandWindowsPathEnvironmentVariables(env, platform)
  const pathKey = resolvePathEnvKey(env, platform, sourceEnv)
  const pathDelimiter = platform === 'win32' ? ';' : ':'
  const currentPath =
    env[pathKey] ?? expandWindowsEnvironmentVariables(sourceEnv[pathKey] ?? '', sourceEnv)
  const currentSegments = splitPathSegments(currentPath, pathDelimiter)

  if (persistedSegments.length === 0) {
    return
  }

  const persistedKeys = new Set(persistedSegments.map(normalizeSegmentKey))
  // Why: keep launch-time and Orca-injected entries that have no persisted position, on the side
  // of the user PATH they were added on, so append-only seeds never outrank it (#64287).
  const leading: string[] = []
  const trailing: string[] = []
  let pastUserPath = false
  for (const segment of currentSegments) {
    if (persistedKeys.has(normalizeSegmentKey(segment))) {
      pastUserPath = true
    } else if (pastUserPath) {
      trailing.push(segment)
    } else {
      leading.push(segment)
    }
  }
  const merged = dedupeSegments([...leading, ...persistedSegments, ...trailing]).join(pathDelimiter)

  if (merged !== currentPath) {
    env[pathKey] = merged
  }
}
