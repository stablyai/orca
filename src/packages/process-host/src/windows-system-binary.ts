// Use Windows separators even when planning commands or testing from a POSIX host.
import { win32 as pathWin32 } from 'node:path'

const WINDOWS_DRIVE_PREFIX = /^[a-z]:[\\/]/i

/** Win32 resolves environment names case-insensitively, picking the ASCII-first alias. */
function readCaseInsensitiveEnv(
  env: NodeJS.ProcessEnv | undefined,
  lowerKey: string
): string | undefined {
  if (!env) {
    return undefined
  }
  let winnerKey: string | undefined
  let winnerValue: string | undefined
  for (const key of Object.keys(env)) {
    const value = env[key]
    if (
      key.toLowerCase() === lowerKey &&
      typeof value === 'string' &&
      (winnerKey === undefined || key < winnerKey)
    ) {
      winnerKey = key
      winnerValue = value
    }
  }
  const trimmed = winnerValue?.trim()
  return trimmed || undefined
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
  return pathWin32.join(windowsSystemRoot(env, fallbackEnv), 'System32', 'cmd.exe')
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
