import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { readNodeFileHandleWithinLimit } from '../../../../shared/file-content/node-bounded-file-reader'
import { toWindowsWslPath } from '../../../../shared/file-access/wsl-paths'
import {
  CLAUDE_PROFILE_CLEANUP_VERSION,
  claudeProfileMarkerPath,
  type ClaudeProfileDescriptor
} from '../claude-profile-paths'

export type WslMarkerState = 'missing' | 'pending' | 'complete'
const [MAX, DEFAULT_TIMEOUT_MS] = [64 * 1024, 2_000]
const NOFOLLOW =
  constants.O_RDONLY | (process.platform === 'win32' ? 0 : (constants.O_NOFOLLOW ?? 0))
const inFlight = new Map<string, Promise<WslMarkerState>>()
/** Bound an async operation without leaving a dangling timer after settlement. */
export function raceTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  if (ms <= 0) {
    return Promise.resolve(fallback)
  }
  let t: ReturnType<typeof setTimeout> | undefined
  const gate = new Promise<T>((r) => (t = setTimeout(r, ms, fallback).unref()))
  return Promise.race([p, gate]).finally(() => clearTimeout(t))
}
async function readUncMarker(unc: string): Promise<WslMarkerState> {
  const st = await lstat(unc).catch(() => null)
  if (!st || !st.isFile() || st.isSymbolicLink() || st.size > MAX) {
    return st ? 'pending' : 'missing'
  }
  try {
    const fh = await open(unc, NOFOLLOW)
    const buf = await readNodeFileHandleWithinLimit(fh, MAX, { regularFileOnly: true })
      .then((r) => r.buffer)
      .finally(() => fh.close().catch(() => {}))
    const p: unknown = JSON.parse(buf.toString('utf8'))
    const v = typeof p === 'object' && p !== null ? Reflect.get(p, 'cleanupVersion') : undefined
    const ok = typeof v === 'number' && Number.isSafeInteger(v)
    return ok && v >= CLAUDE_PROFILE_CLEANUP_VERSION ? 'complete' : 'pending'
  } catch {
    return 'pending'
  }
}
/** Bounded, single-flight, no-symlink UNC marker check so completed launches skip helper staging. */
export function readWslMarkerState(
  distro: string,
  profile: ClaudeProfileDescriptor,
  timeoutMs = DEFAULT_TIMEOUT_MS
): Promise<WslMarkerState> {
  const unc = toWindowsWslPath(claudeProfileMarkerPath(profile), distro)
  const key = `${distro.toLowerCase()}\0${unc}`
  const run = () =>
    readUncMarker(unc).finally(() => void (inFlight.get(key) === work && inFlight.delete(key)))
  const work = inFlight.get(key) ?? run()
  return (inFlight.set(key, work), raceTimeout(work, timeoutMs, 'pending'))
}
