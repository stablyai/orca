import { stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { isWslUncPath } from '../../../shared/file-access/wsl-paths'
import { stripWin32LongPathPrefix } from '../../../shared/file-access/windows-path-access'

const WINDOWS_DRIVE_PATH = /^[A-Za-z]:[\\/]/

export type AntigravityProcessCwdOptions = {
  platform?: NodeJS.Platform
  homedir?: () => string
  tmpdir?: () => string
  isDirectory?: (path: string) => Promise<boolean> | boolean
}

export function isWindowsWslUncPath(
  cwd: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  return platform === 'win32' && isWslUncPath(stripWin32LongPathPrefix(cwd))
}

function readWindowsEnv(
  env: Readonly<Record<string, string | undefined>>,
  name: string
): string | undefined {
  const direct = env[name]?.trim()
  if (direct) {
    return direct
  }
  const upper = name.toUpperCase()
  for (const [key, value] of Object.entries(env)) {
    if (key.toUpperCase() === upper) {
      const trimmed = value?.trim()
      if (trimmed) {
        return trimmed
      }
    }
  }
  return undefined
}

function isLocalWindowsDriveCandidate(value: string): boolean {
  const stripped = stripWin32LongPathPrefix(value)
  return WINDOWS_DRIVE_PATH.test(stripped) && !isWslUncPath(stripped)
}

async function isExistingDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}

function readFallbackDirectory(read: () => string): string | undefined {
  try {
    return read().trim() || undefined
  } catch {
    return undefined
  }
}

// On Windows, spawning agy.exe with a WSL UNC process cwd makes its token storage falsely detect
// WSL and bypass Windows Credential Manager; keep a local Windows cwd and pass the UNC path over ACP.
export async function resolveAntigravityProcessCwd(
  cwd: string,
  env: Readonly<Record<string, string | undefined>>,
  options: AntigravityProcessCwdOptions = {}
): Promise<string> {
  const platform = options.platform ?? process.platform
  if (!isWindowsWslUncPath(cwd, platform)) {
    return cwd
  }
  const homeDrive = readWindowsEnv(env, 'HOMEDRIVE')
  const homePath = readWindowsEnv(env, 'HOMEPATH')
  const candidates = [
    readWindowsEnv(env, 'USERPROFILE'),
    homeDrive && homePath ? `${homeDrive}${homePath}` : undefined,
    readFallbackDirectory(options.homedir ?? homedir),
    readFallbackDirectory(options.tmpdir ?? tmpdir)
  ].filter(
    (candidate): candidate is string =>
      candidate !== undefined && isLocalWindowsDriveCandidate(candidate)
  )
  const checkDirectory =
    options.isDirectory ?? (platform === process.platform ? isExistingDirectory : () => true)
  for (const candidate of candidates) {
    if (await checkDirectory(candidate)) {
      return candidate
    }
  }
  return candidates[0] ?? cwd
}
