import { lstat, stat } from 'node:fs/promises'
import { win32 } from 'node:path'
import { windowsSystemRoot } from './windows-system-binary'

// Cap unsettled probes below libuv's 4-thread default pool so hung drives cannot starve unrelated I/O.
const MAX_STALLED_DIRECTORY_PROBES = 2
// The app cannot run once its system drive hangs, so that drive may use one more slot at the cap.
const SYSTEM_DRIVE_PROBE_SLOTS = MAX_STALLED_DIRECTORY_PROBES + 1

export type AsyncProbeOutcome = 'found' | 'missing' | 'timeout'

export function normalizeWindowsDirKey(dir: string): string {
  const normalized = win32
    .normalize(dir)
    .replace(/[\\/]+$/, '')
    .toLowerCase()
  return normalized || dir.toLowerCase()
}

export function searchWindowsPathDirectories(pathValue: string, env: NodeJS.ProcessEnv): string[] {
  const dirs: string[] = []
  const seen = new Set<string>()
  for (const rawEntry of pathValue.split(';')) {
    const trimmed = rawEntry.trim().replace(/^"(.*)"$/, '$1')
    // Skip empty and relative PATH entries (e.g. '.') so cwd is never searched.
    if (!trimmed || !win32.isAbsolute(trimmed)) {
      continue
    }
    const key = normalizeWindowsDirKey(trimmed)
    if (!seen.has(key)) {
      seen.add(key)
      dirs.push(trimmed)
    }
  }
  const system32Dir = win32.join(windowsSystemRoot(env), 'System32')
  if (!seen.has(normalizeWindowsDirKey(system32Dir))) {
    dirs.push(system32Dir)
  }
  return dirs
}

/** Directory key to the time its probe timed out; an entry lasts until that probe settles. */
const stalledDirectories = new Map<string, number>()
const activeDirectoryProbes = new Map<string, Promise<void>>()
const slotWaiters: (() => void)[] = []
const stallSettledListeners = new Set<() => void>()
let settledStalls = 0

export function settledStallCount(): number {
  return settledStalls
}

/** Resolves true once any stalled probe settles after `sinceCount`; gives up `waitMs` after the newest stall or at `stopAt`. */
export async function waitForStalledProbe(
  sinceCount: number,
  waitMs: number,
  stopAt: number
): Promise<boolean> {
  const now = performance.now()
  if (now >= stopAt) {
    return false
  }
  if (settledStalls !== sinceCount) {
    return true
  }
  const remaining = Math.min(stopAt, Math.max(...stalledDirectories.values()) + waitMs) - now
  if (remaining <= 0) {
    return false
  }
  return new Promise<boolean>((resolve) => {
    const finish = (settled: boolean): void => {
      clearTimeout(timer)
      stallSettledListeners.delete(onSettled)
      resolve(settled)
    }
    const onSettled = (): void => finish(true)
    const timer = setTimeout(() => finish(false), remaining)
    timer.unref?.()
    stallSettledListeners.add(onSettled)
  })
}

function probeSlots(dirKey: string): number {
  if (stalledDirectories.size < MAX_STALLED_DIRECTORY_PROBES) {
    return MAX_STALLED_DIRECTORY_PROBES
  }
  const systemDrive = win32.parse(windowsSystemRoot()).root.toLowerCase()
  const onSystemDrive = (key: string): boolean => win32.parse(key).root === systemDrive
  return onSystemDrive(dirKey) && ![...stalledDirectories.keys()].some(onSystemDrive)
    ? SYSTEM_DRIVE_PROBE_SLOTS
    : MAX_STALLED_DIRECTORY_PROBES
}

export async function defaultIsFileAsync(filePath: string): Promise<boolean> {
  try {
    return (await stat(filePath)).isFile()
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return false
    }
    // Store app aliases (WindowsApps\python.exe, winget.exe) are reparse points libuv launches but stat cannot follow.
    try {
      return !(await lstat(filePath)).isDirectory()
    } catch {
      return false
    }
  }
}

export async function probeCandidateAsync(
  filePath: string,
  dirKey: string,
  isFile: (filePath: string) => Promise<boolean>,
  probeTimeoutMs: number
): Promise<AsyncProbeOutcome> {
  while (true) {
    if (stalledDirectories.has(dirKey)) {
      return 'timeout'
    }
    const active = activeDirectoryProbes.get(dirKey)
    if (active) {
      await active
      continue
    }
    if (stalledDirectories.size >= probeSlots(dirKey)) {
      return 'timeout'
    }
    if (activeDirectoryProbes.size + stalledDirectories.size >= probeSlots(dirKey)) {
      await new Promise<void>((resolve) => {
        slotWaiters.push(resolve)
      })
      // Pass the slot on if this directory became busy or stalled while we waited.
      if (
        activeDirectoryProbes.has(dirKey) ||
        stalledDirectories.has(dirKey) ||
        stalledDirectories.size >= probeSlots(dirKey)
      ) {
        slotWaiters.shift()?.()
      }
      continue
    }
    break
  }
  let releaseGate!: () => void
  const gate = new Promise<void>((resolve) => {
    releaseGate = resolve
  })
  activeDirectoryProbes.set(dirKey, gate)

  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    let probePromise: Promise<boolean>
    try {
      probePromise = Promise.resolve(isFile(filePath))
    } catch {
      return 'missing'
    }
    return await new Promise<AsyncProbeOutcome>((resolve) => {
      let settled = false
      const finish = (outcome: AsyncProbeOutcome): void => {
        if (settled) {
          return
        }
        settled = true
        clearTimeout(timer)
        resolve(outcome)
      }
      timer = setTimeout(() => {
        stalledDirectories.set(dirKey, performance.now())
        const clearStalled = (): void => {
          stalledDirectories.delete(dirKey)
          settledStalls += 1
          for (const listener of stallSettledListeners) {
            listener()
          }
          slotWaiters.shift()?.()
        }
        void probePromise.then(clearStalled, clearStalled)
        finish('timeout')
      }, probeTimeoutMs)
      timer.unref?.()
      probePromise.then(
        (exists) => finish(exists ? 'found' : 'missing'),
        () => finish('missing')
      )
    })
  } finally {
    clearTimeout(timer)
    activeDirectoryProbes.delete(dirKey)
    releaseGate()
    slotWaiters.shift()?.()
  }
}
