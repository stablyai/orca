import { runProcess } from '@orca/process-host'
import {
  PERSISTED_WINDOWS_PATH_CACHE_TTL_MS,
  peekPersistedWindowsPathCache,
  WINDOWS_PATH_REGISTRY_KEYS
} from '../pty/environment/windows-environment-path'
import { expandWindowsEnvironmentVariables } from '../../shared/shell/launch/windows-environment-expansion'
import { getRegExePath } from '../windows/windows-command-paths'
import { remainingMs, type SignInPreparation, signInEnvironmentError } from './sign-in-preparation'

const REGISTRY_OUTPUT_LIMIT_BYTES = 8 * 1024 * 1024
const EXPANDED_PATH_LIMIT_BYTES = 8 * 1024 * 1024

/** Upper bound of a `%VAR%` expansion, counted before building it. */
function expandedLengthWithin(
  value: string,
  env: Readonly<Record<string, string | undefined>>,
  limit: number
): boolean {
  const lowerKeys = new Map(Object.keys(env).map((key) => [key.toLowerCase(), key]))
  let length = value.length
  for (const match of value.matchAll(/%([^%]+)%/g)) {
    const name = match[1] ?? ''
    const key = env[name] !== undefined ? name : lowerKeys.get(name.toLowerCase())
    const replacement = key ? env[key] : undefined
    if (typeof replacement === 'string') {
      length += replacement.length - match[0].length
    }
    // UTF-16 units bound UTF-8 bytes within a factor of three.
    if (length * 3 > limit) {
      return false
    }
  }
  return true
}

/** One hive through reg.exe, the way the native reader qualifies it: a string Path, or none. */
async function queryRegistryPath(
  key: string,
  valueName: string,
  operation: SignInPreparation
): Promise<{ failed: true } | { failed: false; segments: string[] }> {
  const timeoutMs = remainingMs(operation)
  const settled = Promise.withResolvers<void>()
  operation.track(settled.promise)
  const result = await runProcess({
    program: getRegExePath(process.env),
    args: ['query', key],
    timeoutMs,
    signal: operation.signal,
    maxOutputBytes: REGISTRY_OUTPUT_LIMIT_BYTES,
    onChildTerminated: () => settled.resolve()
  }).catch(() => null)
  operation.signal.throwIfAborted()
  if (result === null) {
    settled.resolve()
    return { failed: true }
  }
  // A cut-short or out-of-time read could hide part of PATH: sign-in's own failure, never a fallback.
  if (result.timedOut || result.outputTruncated) {
    throw signInEnvironmentError()
  }
  if (result.code !== 0) {
    return { failed: true }
  }
  const pattern = new RegExp(`^\\s*${valueName}\\s+(REG_\\w+)\\s+(.*)$`, 'i')
  const line = result.stdout
    .split(/\r?\n/)
    .map((entry) => pattern.exec(entry))
    .find((match) => match !== null)
  if (!line) {
    return { failed: false, segments: [] }
  }
  const type = line[1]?.toUpperCase()
  if (type !== 'REG_SZ' && type !== 'REG_EXPAND_SZ') {
    throw signInEnvironmentError()
  }
  const value = line[2]?.trim() ?? ''
  if (!expandedLengthWithin(value, process.env, EXPANDED_PATH_LIMIT_BYTES)) {
    throw signInEnvironmentError()
  }
  return {
    failed: false,
    segments: expandWindowsEnvironmentVariables(value, process.env)
      .split(';')
      .map((segment) => segment.trim())
      .filter(Boolean)
  }
}

/** The saved Windows PATH a chat launch merges: a fresh committed read, else one private batch. */
export async function signInPersistedWindowsPath(
  operation: SignInPreparation,
  forceFresh: boolean
): Promise<string[]> {
  const peek = peekPersistedWindowsPathCache()
  if (
    !forceFresh &&
    peek.readAt !== null &&
    Date.now() - peek.readAt < PERSISTED_WINDOWS_PATH_CACHE_TTL_MS
  ) {
    return peek.segments
  }
  const resolved: string[][] = []
  // HKLM then HKCU, one at a time, as the merge orders them.
  for (const [index, [key, valueName]] of WINDOWS_PATH_REGISTRY_KEYS.entries()) {
    const read = await queryRegistryPath(key, valueName, operation)
    const segments = read.failed ? peek.lastGoodByHive[index] : read.segments
    if (!segments) {
      // A hive with no good read ever leaves PATH as captured, as chat's reader does.
      return []
    }
    resolved.push(segments)
  }
  return resolved.flat()
}

