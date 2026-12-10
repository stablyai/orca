import { constants as fsConstants } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { posix as pathPosix } from 'node:path'

// Free of the PowerShell bootstrap imports so the startup PATH/env probes stay light.
const POSIX_PWSH_NAMES = new Set(['pwsh', 'pwsh-preview'])

/** A leading '-' is the login-shell argv[0] convention. */
const posixPwshName = (shellPath: string): string =>
  pathPosix.basename(shellPath).replace(/^-/, '').toLowerCase()

export function isPosixPwshShell(shellPath: string | null | undefined): boolean {
  return shellPath ? POSIX_PWSH_NAMES.has(posixPwshName(shellPath)) : false
}

/** Only honoured as pwsh's first argument; on Unix it re-execs through `/bin/sh -l`. */
export const POSIX_PWSH_LOGIN_ARG = '-Login'

/** A non-interactive pwsh login run of `command`. */
export function posixPwshCommandArgs(command: string): string[] {
  return [POSIX_PWSH_LOGIN_ARG, '-NoLogo', '-NonInteractive', '-Command', command]
}

function posixPwshInstallCandidates(name: string): string[] {
  // The family follows the normalized name; PATH lookups keep the spelling as given.
  if (posixPwshName(name) === 'pwsh-preview') {
    // Preview installs side by side under 7-preview, plus the pwsh-preview links Homebrew and deb/rpm/Snap add.
    return process.platform === 'darwin'
      ? [
          '/opt/homebrew/bin/pwsh-preview',
          '/usr/local/bin/pwsh-preview',
          '/usr/local/microsoft/powershell/7-preview/pwsh'
        ]
      : process.platform === 'linux'
        ? [
            '/usr/bin/pwsh-preview',
            '/opt/microsoft/powershell/7-preview/pwsh',
            '/snap/bin/pwsh-preview'
          ]
        : []
  }
  let home = ''
  try {
    home = homedir()
  } catch {
    // No home: skip the per-user installs.
  }
  const dotnetTool = home ? [pathPosix.join(home, '.dotnet', 'tools', 'pwsh')] : []
  if (process.platform === 'darwin') {
    return [
      // Homebrew (Apple silicon, then Intel, where the Microsoft .pkg also links), .pkg payload, MacPorts.
      '/opt/homebrew/bin/pwsh',
      '/usr/local/bin/pwsh',
      '/usr/local/microsoft/powershell/7/pwsh',
      '/opt/local/bin/pwsh',
      ...dotnetTool
    ]
  }
  if (process.platform === 'linux') {
    return [
      // deb/rpm, tarball, Snap, Linuxbrew.
      '/usr/bin/pwsh',
      '/usr/local/bin/pwsh',
      '/opt/microsoft/powershell/7/pwsh',
      '/snap/bin/pwsh',
      '/home/linuxbrew/.linuxbrew/bin/pwsh',
      ...(home ? [pathPosix.join(home, '.linuxbrew', 'bin', 'pwsh')] : []),
      ...dotnetTool
    ]
  }
  return []
}

async function isExecutableFile(path: string): Promise<boolean> {
  try {
    await access(path, fsConstants.X_OK)
    return (await stat(path)).isFile()
  } catch {
    return false
  }
}

/** True for a bare pwsh name on macOS/Linux, the only input resolvePosixPaneShellPath changes. */
export function needsPosixPaneShellResolution(shellPath: string): boolean {
  return process.platform !== 'win32' && !shellPath.includes('/') && isPosixPwshShell(shellPath)
}

/** Bare pwsh -> absolute path via the spawn PATH, then installs a Finder/desktop-entry PATH misses. */
export async function resolvePosixPaneShellPath(
  shellPath: string,
  spawnPathValue = process.env.PATH ?? ''
): Promise<string> {
  if (!needsPosixPaneShellResolution(shellPath)) {
    return shellPath
  }
  for (const dir of spawnPathValue.split(':')) {
    if (!pathPosix.isAbsolute(dir)) {
      // Skip empty and cwd-relative entries so a workspace file never becomes the pane shell.
      continue
    }
    const candidate = pathPosix.join(dir, shellPath)
    if (await isExecutableFile(candidate)) {
      return candidate
    }
  }
  for (const candidate of posixPwshInstallCandidates(shellPath)) {
    if (await isExecutableFile(candidate)) {
      return candidate
    }
  }
  return shellPath
}

type RunningPaneShellLookup = {
  key: string
  result?: string
  /** Callers waiting for it to end. One that times out removes itself, so a lookup that never
   *  settles keeps no reaction per abandoned caller. */
  waiters: Set<() => void>
}

let runningLookup: RunningPaneShellLookup | undefined

function startPaneShellLookup(
  key: string,
  shellPath: string,
  spawnPathValue: string
): RunningPaneShellLookup {
  const entry: RunningPaneShellLookup = { key, waiters: new Set() }
  runningLookup = entry
  const settled = (result?: string): void => {
    entry.result = result
    if (runningLookup === entry) {
      runningLookup = undefined
    }
    for (const wake of entry.waiters) {
      wake()
    }
    entry.waiters.clear()
  }
  resolvePosixPaneShellPath(shellPath, spawnPathValue).then(settled, () => settled())
  return entry
}

/** True once `entry` ends, false at `deadline`. */
function waitForPaneShellLookup(entry: RunningPaneShellLookup, deadline: number): Promise<boolean> {
  return new Promise((resolve) => {
    const wake = (): void => {
      clearTimeout(timer)
      resolve(true)
    }
    const timer = setTimeout(
      () => {
        entry.waiters.delete(wake)
        resolve(false)
      },
      Math.max(0, deadline - Date.now())
    )
    entry.waiters.add(wake)
  })
}

/** resolvePosixPaneShellPath, one at a time. A timed-out caller stops waiting, but a hung mount's
 *  fs check stays queued on the thread pool that every fs call shares. A caller shares the running
 *  lookup for its shell and PATH, or waits for it to end and then starts its own. Nothing is queued
 *  for a caller, so one that gives up at `deadline` leaves no work behind. */
async function serializedPaneShellLookup(
  shellPath: string,
  spawnPathValue: string,
  deadline: number
): Promise<string | null> {
  const key = `${shellPath}\0${spawnPathValue}`
  for (;;) {
    if (!runningLookup && Date.now() >= deadline) {
      return null
    }
    const running = runningLookup ?? startPaneShellLookup(key, shellPath, spawnPathValue)
    if (!(await waitForPaneShellLookup(running, deadline))) {
      return null
    }
    if (running.key === key) {
      return running.result ?? shellPath
    }
  }
}

/** resolvePosixPaneShellPath within a probe's budget, which ends at `deadline` (ms since epoch):
 *  null once it runs out, so a hung mount can't stall the probe before its own timer starts. */
export async function resolvePosixPaneShellPathBy(
  shellPath: string,
  spawnPathValue: string,
  deadline: number
): Promise<string | null> {
  if (!needsPosixPaneShellResolution(shellPath)) {
    return shellPath
  }
  return serializedPaneShellLookup(shellPath, spawnPathValue, deadline)
}

/** How long a pane spawn waits for a bare pwsh lookup before leaving the name to the spawn's own fallback. */
export const POSIX_PANE_SHELL_RESOLVE_TIMEOUT_MS = 2_000

/** resolvePosixPaneShellPath for a pane spawn: a PATH entry on a hung mount keeps the bare name
 *  after POSIX_PANE_SHELL_RESOLVE_TIMEOUT_MS instead of leaving the pane in creation. */
export async function resolvePosixPaneShellPathForSpawn(
  shellPath: string,
  spawnPathValue = process.env.PATH ?? ''
): Promise<string> {
  const deadline = Date.now() + POSIX_PANE_SHELL_RESOLVE_TIMEOUT_MS
  return (await resolvePosixPaneShellPathBy(shellPath, spawnPathValue, deadline)) ?? shellPath
}
