import { realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { resolveWrapperProbePrefixArgs } from '../../shared/agent-launch/catalog/agent-executable-identity'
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

const ENV_ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=/
const SCRIPT_WRAPPER_RUNTIMES = new Set(['node', 'nodejs', 'bun', 'tsx', 'ts-node'])

function normalizeCommandBasename(command: string): string {
  const base = command.split(/[\\/]/).pop() ?? command
  return base.toLowerCase().replace(/\.(?:exe|cmd|bat|ps1)$/i, '')
}

function mergeEnvAssignments(
  baseEnv: NodeJS.ProcessEnv,
  assignments: Readonly<Record<string, string>>
): NodeJS.ProcessEnv {
  const merged: NodeJS.ProcessEnv = { ...baseEnv }
  for (const [key, value] of Object.entries(assignments)) {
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
  return merged
}

/** Include path, canonical realpath, and stat metadata so swaps, edits, and symlink changes invalidate cache. */
export async function readExecutableFileStamp(filePath: string): Promise<string | null> {
  try {
    const canonical = await realpath(filePath)
    const stats = await stat(canonical)
    return stats.isFile()
      ? `${filePath}|${canonical}:${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeMs}:${stats.ctimeMs}:${stats.mode}`
      : null
  } catch {
    return null
  }
}

/** Stamp outer executable, resolved inner `env` executable under effective env, and any wrapper script; null bypasses cache. */
export async function readLocalInvocationStamp(
  executablePath: string,
  args: readonly string[],
  probeArgsCount: number,
  runEnv: NodeJS.ProcessEnv
): Promise<string | null> {
  const outerStamp = await readExecutableFileStamp(executablePath)
  if (!outerStamp) {
    return null
  }
  const prefixArgs = args.slice(0, Math.max(0, args.length - probeArgsCount))
  if (prefixArgs.length === 0) {
    return outerStamp
  }
  const outerBase = normalizeCommandBasename(executablePath)
  if (outerBase === 'env') {
    const wrapperAssignments: Record<string, string> = {}
    let index = 0
    while (index < prefixArgs.length && ENV_ASSIGNMENT_RE.test(prefixArgs[index])) {
      const assignment = prefixArgs[index]
      const eqIndex = assignment.indexOf('=')
      wrapperAssignments[assignment.slice(0, eqIndex)] = assignment.slice(eqIndex + 1)
      index += 1
    }
    const innerCommand = prefixArgs[index]
    if (!innerCommand || innerCommand.startsWith('-')) {
      return null
    }
    const effectiveEnv = mergeEnvAssignments(runEnv, wrapperAssignments)
    const innerExecutable = await resolveCommandOnLocalPath(
      expandHomeCommand(innerCommand, process.platform),
      { env: effectiveEnv }
    )
    if (!innerExecutable) {
      return null
    }
    const innerStamp = await readExecutableFileStamp(innerExecutable)
    if (!innerStamp) {
      return null
    }
    const innerBase = normalizeCommandBasename(innerCommand)
    const innerRest = prefixArgs.slice(index + 1)
    if (SCRIPT_WRAPPER_RUNTIMES.has(innerBase)) {
      const scriptToken = resolveWrapperProbePrefixArgs(innerCommand, innerRest)?.at(-1)
      if (!scriptToken) {
        return null
      }
      const scriptStamp = await readExecutableFileStamp(
        expandHomeCommand(scriptToken, process.platform)
      )
      return scriptStamp ? `${outerStamp}|${innerStamp}|${scriptStamp}` : null
    }
    return innerRest.length === 0 ? `${outerStamp}|${innerStamp}` : null
  }
  if (SCRIPT_WRAPPER_RUNTIMES.has(outerBase)) {
    const scriptToken = resolveWrapperProbePrefixArgs(executablePath, prefixArgs)?.at(-1)
    if (!scriptToken) {
      return null
    }
    const scriptStamp = await readExecutableFileStamp(
      expandHomeCommand(scriptToken, process.platform)
    )
    return scriptStamp ? `${outerStamp}|${scriptStamp}` : null
  }
  return null
}
