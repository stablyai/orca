// Use Windows separators even when planning commands or testing from a POSIX host.
import { win32 as pathWin32 } from 'node:path'

const WINDOWS_DRIVE_PREFIX = /^[a-z]:[\\/]/i

let warnedInvalidComSpec = false

function readCaseInsensitiveEnv(
  env: NodeJS.ProcessEnv | undefined,
  lowerKey: string
): string | undefined {
  if (!env) {
    return undefined
  }
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === lowerKey && typeof value === 'string') {
      const trimmed = value.trim()
      if (trimmed) {
        return trimmed
      }
    }
  }
  return undefined
}

function driveRootedOrUndefined(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed && WINDOWS_DRIVE_PREFIX.test(trimmed) ? trimmed : undefined
}

// Absolute drive-rooted system paths avoid stripped/blank env vars and cwd-relative lookups.
export function windowsSystemRoot(
  env: NodeJS.ProcessEnv = process.env,
  fallbackEnv?: NodeJS.ProcessEnv
): string {
  return (
    driveRootedOrUndefined(readCaseInsensitiveEnv(env, 'systemroot')) ??
    driveRootedOrUndefined(readCaseInsensitiveEnv(env, 'windir')) ??
    driveRootedOrUndefined(readCaseInsensitiveEnv(fallbackEnv, 'systemroot')) ??
    driveRootedOrUndefined(readCaseInsensitiveEnv(fallbackEnv, 'windir')) ??
    'C:\\Windows'
  )
}

export function windowsComSpec(
  env: NodeJS.ProcessEnv = process.env,
  fallbackEnv?: NodeJS.ProcessEnv
): string {
  const candidate =
    readCaseInsensitiveEnv(env, 'comspec') ?? readCaseInsensitiveEnv(fallbackEnv, 'comspec')
  if (candidate && WINDOWS_DRIVE_PREFIX.test(candidate)) {
    return candidate
  }
  const fallback = pathWin32.join(windowsSystemRoot(env, fallbackEnv), 'System32', 'cmd.exe')
  if (candidate && !warnedInvalidComSpec) {
    warnedInvalidComSpec = true
    console.warn(
      `[process-host] ComSpec "${candidate}" is not drive-rooted; falling back to ${fallback}`
    )
  }
  return fallback
}

export function windowsPowerShellPath(env: NodeJS.ProcessEnv = process.env): string {
  return pathWin32.join(
    windowsSystemRoot(env),
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe'
  )
}

export function windowsSystem32Binary(
  fileName: string,
  env: NodeJS.ProcessEnv = process.env
): string {
  return pathWin32.join(windowsSystemRoot(env), 'System32', fileName)
}
