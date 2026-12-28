/**
 * A drive letter mapped to a distro share (`net use W: \\wsl.localhost\Ubuntu`) names a WSL path
 * Orca only recognises in its UNC spelling. Windows resolves a mapped drive's root to its share.
 */
import { realpath } from 'node:fs'
import { win32 } from 'node:path'
import {
  isAbortSignalReason,
  waitForPromiseWithSignal
} from '#shared/concurrency/abort-signal-reason'
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import {
  isWslMappedDriveLastKnownInWsl,
  wslMappedDriveLastKnownWslShare,
  rememberWslMappedDriveFailure,
  rememberWslMappedDriveRead,
  wslMappedDriveLastKnownShare
} from './wsl-mapped-drive-last-known'
import { blockedWslDistroForPath } from './wsl-path-blocked-distro'
import type { WslDriveWake } from './wsl-mapped-drive-gate-checks'
import { wslDistroStopSeenAt } from '../discovery/wsl-distro-stop-window'
import { WslDistroUnverifiableError, WSL_UNC_RUNNING_LEASE_MS } from './wsl-unc-access-gate'
import { withWslReadPermit, wslFileDistro } from './wsl-unc-read-limit'

const RESOLVE_TIMEOUT_MS = 2_000
const CACHE_TTL_MS = 60_000
const DRIVE_PATH = /^([A-Za-z]):(?:[\\/](.*))?$/

export type WslMappedDriveShareDeps = {
  platform: NodeJS.Platform
  wake?: WslDriveWake
  /** The drive root's final path; a mapped network drive answers with its UNC share. */
  realpathRoot: (root: string, signal?: AbortSignal) => Promise<string>
  /** Whether reading `root` now would boot a stopped distro (or WSL can't say it won't). */
  isRootBlocked: (root: string) => Promise<boolean>
  now: () => number
  timeoutMs: number
}

/** `settledAt` is null while the lookup is in flight; an in-flight lookup never expires. */
type CacheEntry = { settledAt: number | null; lookup: Promise<string | null> }

const cache = new Map<string, CacheEntry>()

const defaultDeps: WslMappedDriveShareDeps = {
  get platform() {
    return process.platform
  },
  // The native call asks Windows for the final path; the JS one keeps the drive letter.
  realpathRoot: (root, signal) => {
    if (signal) {
      return readDriveRootInHelper(root, signal)
    }
    return new Promise((resolve, reject) =>
      realpath.native(root, (error, real) => (error ? reject(error) : resolve(real)))
    )
  },
  isRootBlocked: async (root) => (await blockedWslDistroForPath(root)) !== null,
  now: Date.now,
  timeoutMs: RESOLVE_TIMEOUT_MS
}

/** The UNC share a drive letter maps into a distro, or null for any other drive. */
async function resolveDriveShare(
  letter: string,
  deps: WslMappedDriveShareDeps,
  userAct = false
): Promise<string | null> {
  const key = letter.toUpperCase()
  // In the background, a letter last known in a stopped distro keeps that answer: reading its root
  // boots the distro. A user's add or drop reads it, so a remapped drive saves its new share.
  if (!userAct && isWslMappedDriveLastKnownInWsl(key) && (await deps.isRootBlocked(`${key}:\\`))) {
    return wslMappedDriveLastKnownWslShare(key)
  }
  const cached = cache.get(key)
  const entry =
    cached && (cached.settledAt === null || deps.now() - cached.settledAt < CACHE_TTL_MS)
      ? cached
      : startDriveLookup(key, deps)
  let timer: ReturnType<typeof setTimeout> | undefined
  // A slow share (a cold distro boots its VM) answers null now; its late answer serves the next add.
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), deps.timeoutMs)
  })
  return Promise.race([entry.lookup, timeout]).finally(() => clearTimeout(timer))
}

/** One lookup per drive: a hung share pins one fs thread, never one per add. */
function startDriveLookup(key: string, deps: WslMappedDriveShareDeps): CacheEntry {
  const entry: CacheEntry = { settledAt: null, lookup: Promise.resolve(null) }
  entry.lookup = deps.realpathRoot(`${key}:\\`).then(
    (real) => {
      entry.settledAt = deps.now()
      return rememberWslMappedDriveRead(key, real, deps.now())
    },
    () => {
      // Maps nowhere for now (no such drive, a disconnected share); the next add asks again.
      rememberWslMappedDriveFailure(key, deps.now())
      if (cache.get(key) === entry) {
        cache.delete(key)
      }
      return null
    }
  )
  cache.set(key, entry)
  return entry
}

/**
 * The UNC spelling of a path on a drive mapped to a distro share (`W:\home\u` ->
 * `\\wsl.localhost\Ubuntu\home\u`); null for local drives, other shares, and off Windows.
 */
export async function resolveWslMappedDrivePath(
  path: unknown,
  deps: WslMappedDriveShareDeps = defaultDeps,
  options: { userAct?: boolean } = {}
): Promise<string | null> {
  if (deps.platform !== 'win32' || typeof path !== 'string') {
    return null
  }
  const match = DRIVE_PATH.exec(path)
  if (!match) {
    return null
  }
  const share = await resolveDriveShare(match[1], deps, options.userAct)
  if (!share) {
    return null
  }
  const tail = win32.normalize(match[2] || '.').replace(/^\\+|\\+$/g, '')
  // `..` past the drive root names no folder of the share.
  if (tail === '..' || tail.startsWith('..\\')) {
    return null
  }
  return tail === '' || tail === '.' ? share : `${share}\\${tail}`
}

/**
 * What a drive letter maps to right now; `unverifiable` when Windows didn't answer in time,
 * `disconnected` when it found nothing at a letter last known in WSL.
 */
export type WslMappedDriveRead = { share: string | null } | 'unverifiable' | 'disconnected'

// Reuse at most one child per active read permit. Aborting a stuck native lookup retires its child.
const idleLanes: string[] = []
let laneCount = 0
async function readDriveRootInHelper(root: string, signal: AbortSignal): Promise<string> {
  const lane = idleLanes.pop() ?? `drive-root:${++laneCount}`
  try {
    const { runWslTranscriptFsProcess } =
      await import('../../native-chat/transcript-filesystem/process/wsl-transcript-fs-process-dispatch')
    return await runWslTranscriptFsProcess<string>(
      { operation: 'drive-root', path: root },
      signal,
      lane
    )
  } finally {
    idleLanes.push(lane)
  }
}

type FreshLookup = { serial: number; settled: Promise<WslMappedDriveRead> }
// Serials order fresh lookups, so a request can tell one started after it from an older one.
let freshSerial = 0
const freshLookups = new Map<string, FreshLookup>()

function startFreshLookup(
  key: string,
  deps: WslMappedDriveShareDeps,
  signal: AbortSignal
): FreshLookup {
  const root = `${key}:\\`
  const distro = wslFileDistro(root)
  // The two-second caller can leave while its bounded lookup learns a slow remap.
  const queuedAt = performance.now()
  const deadline = distro && !deps.wake ? new AbortController() : undefined
  const timer = deadline
    ? setTimeout(() => deadline.abort(), WSL_UNC_RUNNING_LEASE_MS).unref()
    : undefined
  const until = deadline?.signal ?? signal
  const lookup = () => {
    if (distro && !deps.wake && wslDistroStopSeenAt(distro) >= queuedAt) {
      throw new WslDistroUnverifiableError(distro)
    }
    const pending = deps.realpathRoot(root, distro ? until : undefined)
    if (deps.wake) {
      deps.wake.lookup = pending.then(
        (real) => ({ distro: parseWslUncPath(real)?.distro, at: performance.now() }),
        () => undefined
      )
    }
    return pending
  }
  const entry: FreshLookup = {
    serial: ++freshSerial,
    settled: withWslReadPermit(distro, until, lookup, 'lookup', deps.wake?.advance).then(
      (real) => ({ share: rememberWslMappedDriveRead(key, real, deps.now()) }),
      (error): WslMappedDriveRead => {
        // A queue timeout says nothing about Windows' drive mapping.
        if (
          isAbortSignalReason(until, error) ||
          error instanceof WslDistroUnverifiableError ||
          (error instanceof Error && 'code' in error && error.code === 'unavailable')
        ) {
          return 'unverifiable'
        }
        return rememberWslMappedDriveFailure(key, deps.now()) ? 'disconnected' : { share: null }
      }
    )
  }
  freshLookups.set(key, entry)
  void entry.settled.finally(() => {
    clearTimeout(timer)
    if (freshLookups.get(key) === entry) {
      freshLookups.delete(key)
    }
  })
  return entry
}

/** Joins a lookup started after `after`; waits out an older one rather than stack another. */
async function freshAnswer(
  key: string,
  deps: WslMappedDriveShareDeps,
  after: number,
  signal: AbortSignal
): Promise<WslMappedDriveRead> {
  for (;;) {
    signal.throwIfAborted()
    const existing = freshLookups.get(key)
    const current = existing ?? startFreshLookup(key, deps, signal)
    const answer = await waitForPromiseWithSignal(current.settled, signal)
    if (!existing || (current.serial > after && answer !== 'unverifiable')) {
      return answer
    }
  }
}

/**
 * Asks Windows again, bypassing the cache, for a decision that rewrites saved state: a drive
 * remapped within the cache's minute must not move a project into another distro or folder.
 * Concurrent reads of a letter share one lookup, so a hung share pins one fs thread.
 */
export async function readWslMappedDriveShareNow(
  letter: string,
  deps: WslMappedDriveShareDeps = defaultDeps,
  timeoutMs: number = deps.timeoutMs
): Promise<WslMappedDriveRead> {
  if (deps.platform !== 'win32' || !/^[A-Za-z]$/.test(letter)) {
    return { share: null }
  }
  const queued = new AbortController()
  const timer = setTimeout(() => queued.abort(), timeoutMs)
  try {
    return await freshAnswer(letter.toUpperCase(), deps, freshSerial, queued.signal)
  } catch (error) {
    if (isAbortSignalReason(queued.signal, error)) {
      return 'unverifiable'
    }
    throw error
  } finally {
    clearTimeout(timer)
  }
}

/**
 * The letter's last answer, classifying an unknown or stale letter with one bounded, cached
 * lookup. When that doesn't settle (or fails) and the letter was last known in WSL, that answer
 * of any age, so the caller's fresh read decides; null when nothing is known.
 */
export async function classifyWslMappedDrive(
  letter: string,
  deps: WslMappedDriveShareDeps = defaultDeps
): Promise<{ share: string | null } | null> {
  if (deps.platform !== 'win32' || !/^[A-Za-z]$/.test(letter)) {
    return { share: null }
  }
  // A minute, as the cache: a remap after that is classified again.
  const known = wslMappedDriveLastKnownShare(letter, CACHE_TTL_MS, deps.now())
  if (known) {
    return known
  }
  await resolveDriveShare(letter, deps)
  const settled = wslMappedDriveLastKnownShare(letter, CACHE_TTL_MS, deps.now())
  if (settled) {
    return settled
  }
  const wslShare = wslMappedDriveLastKnownWslShare(letter)
  return wslShare ? { share: wslShare } : null
}

/**
 * The drive still maps into `distro`, to the share the window showed when it was given one.
 * A drive may map a folder inside the distro; the share is that folder's UNC path.
 */
export function wslMappedDriveMatches(
  share: string | null,
  distro: string,
  expectedShare: string | undefined
): share is string {
  return (
    share !== null &&
    parseWslUncPath(share)?.distro.toLowerCase() === distro.toLowerCase() &&
    (expectedShare === undefined ||
      normalizeRuntimePathForComparison(share) === normalizeRuntimePathForComparison(expectedShare))
  )
}

/**
 * A user act on a drive-letter path last known in WSL (Start and scan, Retry) asks Windows again, so
 * a drive remapped since is not woken or gated as the old distro.
 */
export async function refreshWslMappedDriveForUserAct(
  path: string,
  deps: WslMappedDriveShareDeps = defaultDeps,
  wake?: WslDriveWake
): Promise<void> {
  const letter = DRIVE_PATH.exec(path)?.[1]
  const saved = deps.platform === 'win32' && letter && wslMappedDriveLastKnownWslShare(letter)
  if (saved && letter) {
    // A file read can be queued behind a cold start. Its deadline covers the queue and the lookup.
    const answer = wake
      ? await freshAnswer(letter.toUpperCase(), { ...deps, wake }, freshSerial, wake.signal)
      : await readWslMappedDriveShareNow(letter, deps)
    if (wake && answer === 'unverifiable') {
      throw new WslDistroUnverifiableError(parseWslUncPath(saved)!.distro)
    }
    wake?.advance?.()
    if (wake && typeof answer === 'object' && answer.share) {
      wake.confirmed = answer.share
    }
  }
}
