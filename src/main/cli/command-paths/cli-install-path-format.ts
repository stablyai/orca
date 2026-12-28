import { constants } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { isAbsolute, relative, sep } from 'node:path'
import { expandWindowsEnvironmentVariables } from '#shared/shell/launch/windows-environment-expansion'
import { normalizePathEntry } from '#shared/shell/command-resolution/node-cli-command-resolution'

export function splitPathEntries(platform: NodeJS.Platform, value: string | null): string[] {
  if (!value) {
    return []
  }
  return value
    .split(platform === 'win32' ? ';' : ':')
    .map((entry) => entry.trim())
    .filter(Boolean)
}

export function uniquePathEntries(platform: NodeJS.Platform, entries: string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const entry of entries) {
    const key = platform === 'win32' ? normalizeWindowsPath(entry) : normalizePosixPath(entry)
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    result.push(entry)
  }
  return result
}

export function samePathEntry(
  platform: NodeJS.Platform,
  left: string,
  right: string,
  windowsEnvironment: NodeJS.ProcessEnv = process.env,
  expandWindowsVariables = true
): boolean {
  return platform === 'win32'
    ? normalizeWindowsPath(left, windowsEnvironment, expandWindowsVariables) ===
        normalizeWindowsPath(right, windowsEnvironment, expandWindowsVariables)
    : normalizePosixPath(left) === normalizePosixPath(right)
}

function normalizePosixPath(value: string): string {
  const collapsed =
    value.startsWith('//') && !value.startsWith('///')
      ? `//${value.slice(2).replace(/\/+/g, '/')}`
      : value.replace(/\/+/g, '/')
  const trimmed = collapsed.replace(/\/+$/, '')
  return trimmed.length > 0 ? trimmed : collapsed
}

export function isPathInsideOrEqual(parentPath: string, childPath: string): boolean {
  const childRelative = relative(parentPath, childPath)
  return (
    childRelative === '' ||
    (childRelative !== '..' && !childRelative.startsWith(`..${sep}`) && !isAbsolute(childRelative))
  )
}

export async function isExecutableFile(commandPath: string): Promise<boolean> {
  try {
    const stats = await stat(commandPath)
    if (!stats.isFile()) {
      return false
    }
    await access(commandPath, constants.X_OK)
    return true
  } catch {
    return false
  }
}

export function normalizeWindowsPath(
  value: string,
  env: NodeJS.ProcessEnv = process.env,
  expandEnvironmentVariables = true
): string {
  const unquoted = normalizePathEntry('win32', value)
  return (expandEnvironmentVariables ? expandWindowsEnvironmentVariables(unquoted, env) : unquoted)
    .replaceAll('/', '\\')
    .replace(/\\+$/, '')
    .toLowerCase()
}

export function escapeWindowsBatchValue(value: string): string {
  // cmd.exe expands %VAR% and %0-%9 inside double quotes during batch parsing.
  return value.replaceAll('%', '%%').replaceAll('"', '""')
}

export function isAbsoluteForPlatform(platform: NodeJS.Platform, value: string): boolean {
  if (platform === 'win32') {
    return /^[A-Za-z]:[\\/]/.test(value) || value.startsWith('\\\\')
  }
  return isAbsolute(value)
}
