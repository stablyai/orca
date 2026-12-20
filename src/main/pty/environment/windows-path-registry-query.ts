import type { execFile, execFileSync } from 'node:child_process'
import { runProcess } from '@orca/process-host'
import { expandWindowsEnvironmentVariables } from '../../../shared/shell/launch/windows-environment-expansion'
import { boundWindowsPathEnv } from '../../../shared/shell/launch/windows-path-budget'
import { decodeRegExeOutput } from '../../windows/reg-exe-output-decoding'
import { getRegExePath } from '../../windows/windows-command-paths'
import type { RegistryPathRead } from './windows-path-registry-fallback'
import { readWindowsPathRegistry } from './windows-path-registry-reader'

export const WINDOWS_PATH_REGISTRY_KEYS = [
  ['HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment', 'Path'],
  ['HKCU\\Environment', 'Path']
] as const

export const PERSISTED_WINDOWS_PATH_QUERY_TIMEOUT_MS = 5_000

export const FAILED_REGISTRY_READS: RegistryPathRead[] = WINDOWS_PATH_REGISTRY_KEYS.map(() => ({
  failed: true,
  segments: []
}))

type ExecFile = typeof execFile
type ExecFileSync = typeof execFileSync
/** Stdout of `reg query`, or null when the query failed. */
type RegQuery = (executable: string, args: string[]) => Promise<string | null>

function parseRegistryPathValue(output: string, valueName: string): string | null {
  const valuePattern = new RegExp(`^\\s*${valueName}\\s+REG_\\w+\\s+(.*)$`, 'i')
  for (const line of output.split(/\r?\n/)) {
    const match = valuePattern.exec(line)
    if (match) {
      return match[1]?.trim() ?? ''
    }
  }
  return null
}

function splitPathSegments(pathValue: string, pathDelimiter: string): string[] {
  return pathValue
    .split(pathDelimiter)
    .map((segment) => segment.trim())
    .filter(Boolean)
}

function registryOutputSegments(
  output: string,
  valueName: string,
  env: NodeJS.ProcessEnv,
  pathDelimiter: string
): string[] {
  const value = parseRegistryPathValue(output, valueName)
  return value
    ? splitPathSegments(expandWindowsEnvironmentVariables(value, env), pathDelimiter)
    : []
}

/** Null when the native addon cannot load. */
export function readNativeRegistryPaths(
  env: NodeJS.ProcessEnv,
  pathDelimiter: string
): RegistryPathRead[] | null {
  const reads = readWindowsPathRegistry()
  if (reads === null) {
    return null
  }
  return reads.map((read) => ({
    failed: read.failed,
    segments:
      read.value === null
        ? []
        : splitPathSegments(expandWindowsEnvironmentVariables(read.value, env), pathDelimiter)
  }))
}

function boundedRegQueryEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const copy: NodeJS.ProcessEnv = { ...source }
  boundWindowsPathEnv(copy, { platform: 'win32' })
  return copy
}

function boundedRegQueryEnvIfOversized(
  source: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv | undefined {
  const copy: NodeJS.ProcessEnv = { ...source }
  return boundWindowsPathEnv(copy, { platform: 'win32' }) ? copy : undefined
}

export function execFileRegQuery(run: ExecFile): RegQuery {
  return (executable, args) =>
    new Promise((resolve) => {
      const boundedEnv = boundedRegQueryEnvIfOversized()
      run(
        executable,
        args,
        {
          encoding: 'utf8',
          timeout: PERSISTED_WINDOWS_PATH_QUERY_TIMEOUT_MS,
          windowsHide: true,
          ...(boundedEnv ? { env: boundedEnv } : {})
        },
        (error, stdout) => resolve(error ? null : String(stdout))
      )
    })
}

async function runProcessRegQuery(executable: string, args: string[]): Promise<string | null> {
  try {
    const env = boundedRegQueryEnv()
    const result = await runProcess({
      program: executable,
      args,
      env,
      timeoutMs: PERSISTED_WINDOWS_PATH_QUERY_TIMEOUT_MS,
      // Only reached without the native addon; reg.exe prints in the console code page.
      captureStdoutAsBytes: true
    })
    return result.code === 0 && !result.timedOut
      ? await decodeRegExeOutput(result.stdoutBytes ?? Buffer.alloc(0), { env })
      : null
  } catch {
    return null
  }
}

export function readRegExePathsAsync(
  query: RegQuery,
  env: NodeJS.ProcessEnv,
  pathDelimiter: string
): Promise<RegistryPathRead[]> {
  return Promise.all(
    WINDOWS_PATH_REGISTRY_KEYS.map(async ([key, valueName]) => {
      // Missing /v Path fails reg.exe; querying the key treats an absent value as empty like native reads.
      const stdout = await query(getRegExePath(env), ['query', key])
      return stdout === null
        ? { failed: true, segments: [] }
        : {
            failed: false,
            segments: registryOutputSegments(stdout, valueName, env, pathDelimiter)
          }
    })
  )
}

export function readRegExePathsSync(
  run: ExecFileSync,
  env: NodeJS.ProcessEnv,
  pathDelimiter: string
): RegistryPathRead[] {
  const boundedEnv = boundedRegQueryEnvIfOversized()
  return WINDOWS_PATH_REGISTRY_KEYS.map(([key, valueName]) => {
    try {
      const output = run(getRegExePath(env), ['query', key], {
        encoding: 'utf8',
        timeout: PERSISTED_WINDOWS_PATH_QUERY_TIMEOUT_MS,
        windowsHide: true,
        ...(boundedEnv ? { env: boundedEnv } : {})
      })
      return {
        failed: false,
        segments: registryOutputSegments(output, valueName, env, pathDelimiter)
      }
    } catch {
      return { failed: true, segments: [] }
    }
  })
}

export async function readRegistryHives(
  env: NodeJS.ProcessEnv,
  delimiter: string
): Promise<RegistryPathRead[]> {
  return (
    readNativeRegistryPaths(env, delimiter) ??
    readRegExePathsAsync(runProcessRegQuery, env, delimiter)
  )
}
