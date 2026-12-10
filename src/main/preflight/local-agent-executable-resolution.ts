import { homedir } from 'node:os'
import path from 'node:path'
import { hasPathSeparatorToken } from '../../shared/agent-launch/installation/managed-agent-command-token'
import { runCliFsReadsAsync } from '../../shared/shell/command-resolution/cli-fs-reads'
import { cliCommandsLookup } from '../../shared/shell/command-resolution/node-cli-command-resolution'
import { resolveCommandOnLocalPath } from '../ipc/command-path/command-path-resolver'
import { mergePersistedWindowsPathAsync } from '../pty/environment/windows-environment-path'
import {
  readGuestWindowsDriveMountsAsync,
  withoutWindowsDriveMountDirs
} from '../wsl/filesystem/wsl-guest-windows-drive-path'

export function expandHomeCommand(command: string, platform: NodeJS.Platform): string {
  return command.startsWith('~/') || (platform === 'win32' && command.startsWith('~\\'))
    ? path.join(homedir(), command.slice(2))
    : command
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
  const merged: NodeJS.ProcessEnv = { ...(base ?? process.env) }
  for (const [key, value] of Object.entries(extraEnv)) {
    if (process.platform === 'win32') {
      const lower = key.toLowerCase()
      for (const existingKey of Object.keys(merged)) {
        if (existingKey !== key && existingKey.toLowerCase() === lower) {
          delete merged[existingKey]
        }
      }
    }
    merged[key] = value
  }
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
