import { existsSync } from 'node:fs'
import { access } from 'node:fs/promises'
import { win32 as pathWin32 } from 'node:path'
import { GIT_FOR_WINDOWS_ROOT_MARKERS, classifyGitForWindowsBashLauncher } from './git-bash-paths'

const GIT_BASH_LAUNCHER_MEMO_LIMIT = 64
let launcherMemoGeneration = 0
const gitForWindowsLauncherMemo = new Map<string, boolean>()
const gitForWindowsLauncherInFlight = new Map<string, Promise<boolean>>()

function pathExists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false
  )
}

/** bin/bash.exe launches usr/bin/bash.exe; unknown install names need layout-based detection. */
export function isGitForWindowsBashLauncherPath(
  shellPath: string,
  options: { exists?: (path: string) => boolean } = {}
): boolean {
  const check = classifyGitForWindowsBashLauncher(shellPath)
  if (check.kind === 'known') {
    return check.isLauncher
  }
  const exists = options.exists ?? existsSync
  return GIT_FOR_WINDOWS_ROOT_MARKERS.every((marker) =>
    exists(pathWin32.join(check.installRoot, ...marker))
  )
}

async function hasGitForWindowsRootMarkersAsync(
  installRoot: string,
  checkPathExists: (path: string) => Promise<boolean>
): Promise<boolean> {
  for (const marker of GIT_FOR_WINDOWS_ROOT_MARKERS) {
    if (!(await checkPathExists(pathWin32.join(installRoot, ...marker)))) {
      return false
    }
  }
  return true
}

function recordLauncherMemo(key: string, result: boolean): void {
  if (gitForWindowsLauncherMemo.size >= GIT_BASH_LAUNCHER_MEMO_LIMIT) {
    const oldest = gitForWindowsLauncherMemo.keys().next().value
    if (oldest !== undefined) {
      gitForWindowsLauncherMemo.delete(oldest)
    }
  }
  gitForWindowsLauncherMemo.set(key, result)
}

/** Async layout check with bounded 64-entry memoization for foreground polling. */
export async function isGitForWindowsBashLauncherPathAsync(
  shellPath: string,
  options: { pathExists?: (path: string) => Promise<boolean> } = {}
): Promise<boolean> {
  const check = classifyGitForWindowsBashLauncher(shellPath)
  if (check.kind === 'known') {
    return check.isLauncher
  }
  if (options.pathExists !== undefined) {
    return hasGitForWindowsRootMarkersAsync(check.installRoot, options.pathExists)
  }
  const cached = gitForWindowsLauncherMemo.get(check.key)
  if (cached !== undefined) {
    gitForWindowsLauncherMemo.delete(check.key)
    gitForWindowsLauncherMemo.set(check.key, cached)
    return cached
  }
  const existing = gitForWindowsLauncherInFlight.get(check.key)
  if (existing !== undefined) {
    return existing
  }
  const generation = launcherMemoGeneration
  const pending = hasGitForWindowsRootMarkersAsync(check.installRoot, pathExists)
    .then((result) => {
      if (generation === launcherMemoGeneration) {
        recordLauncherMemo(check.key, result)
      }
      return result
    })
    .finally(() => {
      if (gitForWindowsLauncherInFlight.get(check.key) === pending) {
        gitForWindowsLauncherInFlight.delete(check.key)
      }
    })
  gitForWindowsLauncherInFlight.set(check.key, pending)
  return pending
}

export function clearGitForWindowsLauncherMemo(): void {
  launcherMemoGeneration += 1
  gitForWindowsLauncherMemo.clear()
  gitForWindowsLauncherInFlight.clear()
}
