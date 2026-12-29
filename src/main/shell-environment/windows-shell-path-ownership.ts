import { delimiter, win32 as pathWin32 } from 'node:path'
import { homedir } from 'node:os'
import { orderPortableAgentBins } from '../pty/environment/windows-path-segment-merge'
import { getWindowsAppendOnlySeedDirectories } from '#shared/shell/command-resolution/windows-append-only-seed-dirs'
import {
  resolvePathEnvKey,
  applyWindowsAppPath,
  readWindowsDiscoveryPath,
  windowsAppPathOwner
} from '../pty/environment/windows-app-path'

type PathEnvironment = Record<string, string | undefined>

type AppliedWindowsPath = {
  owner: object | undefined
  appliedValue: string
  baselineValue: string
  pathKey: string
}

function firstPathKey(env: PathEnvironment): string | undefined {
  return Object.keys(env).find((key) => key.toLowerCase() === 'path' && env[key] !== undefined)
}

export function windowsPathSegmentKey(segment: string): string {
  const normalized = pathWin32.normalize(
    segment
      .trim()
      .replace(/^"(.*)"$/, '$1')
      .trim()
  )
  const root = pathWin32.parse(normalized).root
  const withoutTrailingSlash =
    normalized.length > root.length ? normalized.replace(/[\\/]+$/, '') : normalized
  return withoutTrailingSlash.toLowerCase()
}

function splitPath(pathValue: string): string[] {
  return pathValue.split(pathWin32.delimiter).filter(Boolean)
}

export function createWindowsPathKey(): (segment: string) => string {
  const keys = new Map<string, string>()
  return (segment) => {
    let key = keys.get(segment)
    if (key === undefined) {
      key = windowsPathSegmentKey(segment)
      keys.set(segment, key)
    }
    return key
  }
}

function externalAdditions(application: AppliedWindowsPath, currentValue: string): string[] {
  if (currentValue === application.appliedValue) {
    return []
  }
  // Registry refresh can restore baseline entries omitted by the launch cap.
  const appliedKeys = new Set(
    [...splitPath(application.appliedValue), ...splitPath(application.baselineValue)].map(
      windowsPathSegmentKey
    )
  )
  return splitPath(currentValue).filter(
    (segment) => !appliedKeys.has(windowsPathSegmentKey(segment))
  )
}

export class WindowsShellPathOwnership {
  private application: AppliedWindowsPath | null = null

  reset(): void {
    this.application = null
  }

  restore(env: PathEnvironment): void {
    const application = this.application
    if (!application) {
      return
    }
    const pathKey = firstPathKey(env) ?? application.pathKey
    const currentValue = env[pathKey] ?? ''
    const additions = externalAdditions(application, currentValue)
    const applied = new Set(splitPath(application.appliedValue).map(windowsPathSegmentKey))
    const current = new Set(splitPath(currentValue).map(windowsPathSegmentKey))
    const controlled =
      application.owner !== undefined && application.owner === windowsAppPathOwner(env)
    const baseline = splitPath(application.baselineValue).filter((segment) => {
      const key = windowsPathSegmentKey(segment)
      return controlled || (currentValue.length > 0 && (!applied.has(key) || current.has(key)))
    })
    applyWindowsAppPath(
      env,
      [...baseline, ...additions].filter(Boolean).join(pathWin32.delimiter),
      { platform: 'win32' }
    )
    this.application = null
  }

  apply(env: PathEnvironment, value: string, baselineValue?: string): void {
    const pathKey = firstPathKey(env) ?? 'Path'
    this.application = {
      owner: windowsAppPathOwner(env),
      appliedValue: value,
      baselineValue: baselineValue ?? env[pathKey] ?? '',
      pathKey
    }
    env[pathKey] = value
  }
}

function uniquePathSegments(segments: string[], pathKey: (segment: string) => string): string[] {
  const seen = new Set<string>()
  return segments.filter((segment) => {
    const key = pathKey(segment)
    if (seen.has(key)) {
      return false
    }
    seen.add(key)
    return true
  })
}

/** Shell order wins over seeded PATH; report newly added segments for diagnostics. */
export function mergeShellPathSegments(
  segments: string[],
  windowsPathOwnership: WindowsShellPathOwnership
): string[] {
  if (segments.length === 0) {
    return []
  }
  const windows = process.platform === 'win32'
  if (windows) {
    windowsPathOwnership.restore(process.env)
  }
  const envKey = resolvePathEnvKey(process.env, process.platform)
  const current = process.env[envKey] ?? (windows ? '' : (process.env.Path ?? ''))
  const currentForMerge = windows
    ? (readWindowsDiscoveryPath(process.env, 'win32') ?? current)
    : current
  const pathDelimiter = windows ? pathWin32.delimiter : delimiter
  const pathKey = windows ? createWindowsPathKey() : (segment: string): string => segment
  const currentSegments = currentForMerge.split(pathDelimiter).filter(Boolean)
  const shellSegments = uniquePathSegments(segments, pathKey)
  const shellSegmentSet = new Set(shellSegments.map(pathKey))
  const existing = new Set(currentSegments.map(pathKey))
  const merged = [
    ...shellSegments,
    ...currentSegments.filter((segment) => !shellSegmentSet.has(pathKey(segment)))
  ]
  const seeds = windows
    ? new Set(getWindowsAppendOnlySeedDirectories(homedir()).map(pathKey))
    : new Set<string>()
  const recovered = applyWindowsAppPath(
    process.env,
    orderPortableAgentBins(merged).join(pathDelimiter),
    {
      authoritativeSegments: segments,
      lowPrioritySegments: currentSegments.filter(
        (segment) => seeds.has(pathKey(segment)) && !shellSegmentSet.has(pathKey(segment))
      )
    }
  )
  const baseline = uniquePathSegments([...currentSegments, ...recovered], pathKey).join(
    pathDelimiter
  )
  const next = process.env[envKey] ?? ''
  const nextDiscovery = windows ? (readWindowsDiscoveryPath(process.env, 'win32') ?? next) : next
  const retained = next.split(pathDelimiter).filter(Boolean)
  if (next === current && nextDiscovery === currentForMerge) {
    return []
  }
  // Shell ordering must override seeded fallbacks that may resolve stale CLIs.
  if (windows) {
    windowsPathOwnership.apply(process.env, next, baseline)
  } else {
    process.env.PATH = next
  }
  const recoveredKeys = new Set(recovered.map(pathKey))
  return retained.filter(
    (segment) => !existing.has(pathKey(segment)) && !recoveredKeys.has(pathKey(segment))
  )
}
