import type { Stats } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { hasPathSeparatorToken } from '#shared/agent-launch/installation/managed-agent-command-token'
import { runCliFsReadsAsync } from '#shared/shell/command-resolution/cli-fs-reads'
import { cliCommandsLookup } from '#shared/shell/command-resolution/node-cli-command-resolution'
import { resolveCommandOnLocalPath } from '../command-path/command-path-resolver'
import { mergePersistedWindowsPathAsync } from '../pty/environment/windows-environment-path'
import {
  readGuestWindowsDriveMountsAsync,
  withoutWindowsDriveMountDirs
} from '../wsl/filesystem/wsl-guest-windows-drive-path'

export function expandHomeCommand(command: string, platform: NodeJS.Platform): string {
  if (!(command.startsWith('~/') || (platform === 'win32' && command.startsWith('~\\')))) {
    return command
  }
  const home = homedir()
  const suffix = command.slice(2)
  if (platform === 'win32') {
    return path.join(home, suffix)
  }
  // Shell tilde expansion preserves raw traversal; runtime-specific path resolution decides lexically or physically.
  return `${home}${home.endsWith('/') ? '' : '/'}${suffix}`
}

function stringOnlyProcessEnv(): Record<string, string> {
  const result: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) {
      result[key] = value
    }
  }
  return result
}

/** Windows environment keys are case-insensitive; drop alternate-case twins when assigning. */
export function mergeEnvAssignments(
  baseEnv: NodeJS.ProcessEnv,
  assignments: Readonly<Record<string, string>>,
  platform: NodeJS.Platform
): NodeJS.ProcessEnv {
  const merged: NodeJS.ProcessEnv = { ...baseEnv }
  for (const [key, value] of Object.entries(assignments)) {
    if (platform === 'win32') {
      const lower = key.toLowerCase()
      for (const existing of Object.keys(merged)) {
        if (existing !== key && existing.toLowerCase() === lower) {
          delete merged[existing]
        }
      }
    }
    merged[key] = value
  }
  return merged
}

export async function buildAsyncPreflightEnv(
  extraEnv?: Record<string, string>
): Promise<{ env: NodeJS.ProcessEnv | undefined; filteredPath: string | undefined }> {
  let base: Record<string, string> | undefined
  let filteredPath: string | undefined
  if (process.platform === 'win32') {
    base = stringOnlyProcessEnv()
    await mergePersistedWindowsPathAsync(base)
  } else {
    const guestMounts = await readGuestWindowsDriveMountsAsync()
    if (guestMounts.length > 0) {
      base = stringOnlyProcessEnv()
      filteredPath = withoutWindowsDriveMountDirs(base.PATH ?? '', guestMounts)
      base.PATH = filteredPath
    }
  }
  if (!extraEnv) {
    return { env: base, filteredPath }
  }
  const merged = mergeEnvAssignments(base ?? process.env, extraEnv, process.platform)
  return { env: merged, filteredPath: merged.PATH ?? merged.Path }
}

export async function resolveLocalExecutablePath(
  command: string,
  extraEnv?: Record<string, string>
): Promise<string | null> {
  const { env, filteredPath } = await buildAsyncPreflightEnv(extraEnv)
  const onPath = await resolveCommandOnLocalPath(command, { env })
  if (onPath) {
    return onPath
  }
  if (hasPathSeparatorToken(command)) {
    return null
  }
  // Match agent-command-detection.ts fallback order for cold GUI launches.
  try {
    const resolved = await runCliFsReadsAsync(
      cliCommandsLookup([command], {
        ...(filteredPath === undefined ? {} : { pathEnv: filteredPath }),
        skipPathSearch: true
      })
    )
    const candidate = resolved.get(command)
    return candidate && path.isAbsolute(candidate) ? candidate : null
  } catch {
    return null
  }
}

export type ExecutableFileIdentity = {
  stamp: string
  canonicalPath: string
  stats: Stats
}

function executableFileStamp(filePath: string, canonicalPath: string, stats: Stats): string {
  return `${filePath}|${canonicalPath}:${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeMs}:${stats.ctimeMs}:${stats.mode}`
}

/** Path, canonical realpath, and stat metadata let cache entries detect edits and symlink swaps. */
export async function readExecutableFileIdentity(
  filePath: string
): Promise<ExecutableFileIdentity | null> {
  try {
    const canonicalPath = await realpath(filePath)
    const stats = await stat(canonicalPath)
    return stats.isFile()
      ? { stamp: executableFileStamp(filePath, canonicalPath, stats), canonicalPath, stats }
      : null
  } catch {
    return null
  }
}

function readErrorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return undefined
  }
  return typeof error.code === 'string' ? error.code : undefined
}

/** Present file identity, explicit ENOENT miss, or null for transient/unresolvable reads. */
export async function readDependencyFileStamp(
  filePath: string
): Promise<{ kind: 'present'; stamp: string } | { kind: 'missing' } | null> {
  if (!path.isAbsolute(filePath)) {
    return null
  }
  try {
    const canonicalPath = await realpath(filePath)
    const stats = await stat(canonicalPath)
    return stats.isFile()
      ? { kind: 'present', stamp: executableFileStamp(filePath, canonicalPath, stats) }
      : null
  } catch (error) {
    return readErrorCode(error) === 'ENOENT' ? { kind: 'missing' } : null
  }
}
