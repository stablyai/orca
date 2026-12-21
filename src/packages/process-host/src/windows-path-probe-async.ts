import { lstat, stat } from 'node:fs/promises'
import { win32 } from 'node:path'
import { windowsSystemRoot } from './windows-system-binary'

// Cap unsettled probes below libuv's 4-thread default pool so hung drives cannot starve unrelated I/O.
const MAX_STALLED_DIRECTORY_PROBES = 2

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

const stalledDirectories = new Map<string, Promise<boolean>>()
const activeDirectoryProbes = new Map<string, Promise<void>>()
const slotWaiters: (() => void)[] = []

export function clearStalledWindowsPathDirectories(): void {
  stalledDirectories.clear()
  activeDirectoryProbes.clear()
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
    if (stalledDirectories.size >= MAX_STALLED_DIRECTORY_PROBES) {
      return 'timeout'
    }
    if (activeDirectoryProbes.size + stalledDirectories.size >= MAX_STALLED_DIRECTORY_PROBES) {
      await new Promise<void>((resolve) => {
        slotWaiters.push(resolve)
      })
      // Pass the slot on if this directory became busy or stalled while we waited.
      if (
        activeDirectoryProbes.has(dirKey) ||
        stalledDirectories.has(dirKey) ||
        stalledDirectories.size >= MAX_STALLED_DIRECTORY_PROBES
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
        stalledDirectories.set(dirKey, probePromise)
        const clearStalled = (): void => {
          if (stalledDirectories.get(dirKey) === probePromise) {
            stalledDirectories.delete(dirKey)
            slotWaiters.shift()?.()
          }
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
    if (activeDirectoryProbes.get(dirKey) === gate) {
      activeDirectoryProbes.delete(dirKey)
    }
    releaseGate()
    slotWaiters.shift()?.()
  }
}
