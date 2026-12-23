import { access } from 'node:fs/promises'
import { win32 as pathWin32 } from 'node:path'
import { GIT_FOR_WINDOWS_ROOT_MARKERS, classifyGitForWindowsBashLauncher } from './git-bash-paths'

const GIT_BASH_LAUNCHER_MEMO_LIMIT = 64
let launcherMemoGeneration = 0
const gitForWindowsLauncherMemo = new Map<string, boolean>()
const gitForWindowsLauncherInFlight = new Map<string, Promise<boolean>>()

type PathExistsStatus = 'exists' | 'missing' | 'error'

function isNotFoundError(error: unknown): boolean {
  const code =
    typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
  return code === 'ENOENT' || code === 'ENOTDIR'
}

function pathExists(path: string): Promise<PathExistsStatus> {
  return access(path).then(
    () => 'exists',
    (error: unknown) => (isNotFoundError(error) ? 'missing' : 'error')
  )
}

async function hasGitForWindowsRootMarkersAsync(
  installRoot: string,
  checkPathExists: (path: string) => Promise<PathExistsStatus>
): Promise<boolean | undefined> {
  for (const marker of GIT_FOR_WINDOWS_ROOT_MARKERS) {
    const status = await checkPathExists(pathWin32.join(installRoot, ...marker))
    if (status === 'missing') {
      return false
    }
    if (status === 'error') {
      return undefined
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
    const customPathExists = options.pathExists
    const result = await hasGitForWindowsRootMarkersAsync(check.installRoot, async (path) =>
      (await customPathExists(path)) ? 'exists' : 'missing'
    )
    return result === true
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
      if (result !== undefined && generation === launcherMemoGeneration) {
        recordLauncherMemo(check.key, result)
      }
      return result ?? false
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
