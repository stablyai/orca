import { readFile, readlink, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { runProcess } from '@orca/process-host'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import {
  getAgentExecutableIdentityProbe,
  resolveWrapperProbePrefixArgs
} from '../../../shared/agent-launch/catalog/agent-executable-identity'
import { collectRuntimeEnvFileArguments } from '../../../shared/agent-launch/catalog/agent-runtime-env-files'
import { tokenizeCommandLine } from '../../../shared/agent-status/process/agent-command-line-entrypoint'
import { readLibprocProcessFilePath } from '../../../shared/process-observation/darwin/libproc-addon'
import { runPsInProcess } from '../../../shared/process-observation/darwin/libproc-process-table'
import { LSOF_NONBLOCKING_ARGS } from '../../../shared/process-observation/lsof-nonblocking-args'
import { psLocaleEnvironment } from '../../../shared/process-observation/tables/ps-locale-environment'
import { parseLinuxProcStatStartTime } from '../../../shared/process-observation/tables/process-table-snapshot-reader'
import { runCliFsReadsAsync } from '../../../shared/shell/command-resolution/cli-fs-reads'
import { cliRuntimePathPairing } from '../../../shared/shell/command-resolution/node-cli-command-resolution'
import { parseDarwinExecutablePath } from '../../../shared/terminal/pty/native-process/shell-process-readiness'
import { readWindowsProcessCreationTime } from '../../windows/windows-process-table'

const FOREGROUND_PROBE_TIMEOUT_MS = 8_000
const FOREGROUND_PROBE_MAX_OUTPUT_BYTES = 32_768
const FOREGROUND_INSPECT_TIMEOUT_MS = 3_000

export const SCRIPT_WRAPPER_RUNTIMES = new Set(['node', 'nodejs', 'bun', 'tsx', 'ts-node'])

export function normalizeExecutableBasename(token: string): string {
  const base = token.split(/[\\/]/).pop() ?? token
  return base.toLowerCase().replace(/\.(?:exe|cmd|bat|ps1)$/i, '')
}

export function normalizeProcessStartToken(value: string | null | undefined): string {
  return value ? value.trim().replace(/\s+/g, ' ') : ''
}

export async function readFileIdentityStamp(filePath: string): Promise<string | null> {
  try {
    const canonical = await realpath(filePath)
    const stats = await stat(canonical)
    return stats.isFile()
      ? `${canonical}:${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeMs}:${stats.ctimeMs}:${stats.mode}`
      : null
  } catch {
    return null
  }
}

export async function readProcessExecutablePath(
  pid: number,
  command: string,
  platform: NodeJS.Platform
): Promise<string | null> {
  if (platform === 'linux') {
    const target = await readlink(`/proc/${pid}/exe`).catch(() => null)
    return target && !target.endsWith(' (deleted)') ? target : null
  }
  if (platform === 'darwin') {
    const inProcess = await readLibprocProcessFilePath('executable', pid)
    if (inProcess !== undefined) {
      return inProcess
    }
    try {
      const result = await runProcess({
        program: '/usr/sbin/lsof',
        args: [...LSOF_NONBLOCKING_ARGS, '-a', '-p', String(pid), '-d', 'txt', '-Fn'],
        env: psLocaleEnvironment(),
        timeoutMs: FOREGROUND_INSPECT_TIMEOUT_MS
      })
      return !result.timedOut && result.code === 0 ? parseDarwinExecutablePath(result.stdout) : null
    } catch {
      return null
    }
  }
  if (platform === 'win32') {
    const rawTokens = tokenizeCommandLine(command)
    const tokens = rawTokens[0] === '&' ? rawTokens.slice(1) : rawTokens
    const first = tokens[0]
    return first && path.win32.isAbsolute(first) ? first : null
  }
  return null
}

export async function readProcessCwd(
  pid: number,
  platform: NodeJS.Platform
): Promise<string | null> {
  if (platform === 'linux') {
    return readlink(`/proc/${pid}/cwd`).catch(() => null)
  }
  if (platform === 'darwin') {
    return (await readLibprocProcessFilePath('cwd', pid)) ?? null
  }
  return null
}

export async function readProcessStartToken(
  pid: number,
  platform: NodeJS.Platform
): Promise<string | null> {
  if (platform === 'linux') {
    const raw = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => null)
    return raw ? parseLinuxProcStatStartTime(raw) : null
  }
  if (platform === 'darwin') {
    try {
      const env = psLocaleEnvironment()
      const args = ['-o', 'lstart=', '-p', String(pid)]
      const result =
        (await runPsInProcess(args, { env, timeoutMs: FOREGROUND_INSPECT_TIMEOUT_MS })) ??
        (await runProcess({ program: 'ps', args, env, timeoutMs: FOREGROUND_INSPECT_TIMEOUT_MS }))
      return !result.timedOut && result.code === 0
        ? normalizeProcessStartToken(result.stdout) || null
        : null
    } catch {
      return null
    }
  }
  if (platform === 'win32') {
    const creationTimeMs = readWindowsProcessCreationTime(pid)
    return creationTimeMs === null ? null : String(creationTimeMs)
  }
  return null
}

export function splitForegroundCommandTokens(command: string, platform: NodeJS.Platform): string[] {
  const tokens = tokenizeCommandLine(command)
  return platform === 'win32' && tokens[0] === '&' ? tokens.slice(1) : tokens
}

function readErrorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return undefined
  }
  return typeof error.code === 'string' ? error.code : undefined
}

async function readPathDependencyStamp(filePath: string): Promise<string | null> {
  try {
    const canonical = await realpath(filePath)
    const stats = await stat(canonical)
    return stats.isFile()
      ? `${filePath}|${canonical}:${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeMs}:${stats.ctimeMs}:${stats.mode}`
      : `${filePath}|${canonical}:${stats.dev}:${stats.ino}:${stats.mtimeMs}:${stats.ctimeMs}:non-file`
  } catch (error) {
    return readErrorCode(error) === 'ENOENT' ? `missing:${filePath}` : null
  }
}

export async function resolveForegroundScriptProbeTarget(args: {
  pid: number
  command: string
  executablePath: string
  platform: NodeJS.Platform
  readCwd?: (pid: number) => Promise<string | null>
}): Promise<{
  prefixArgs: string[]
  scriptStamp: string
  envFileStamps: string[] | null
} | null> {
  const wrapperPrefix = resolveWrapperProbePrefixArgs(
    args.executablePath,
    splitForegroundCommandTokens(args.command, args.platform).slice(1)
  )
  const scriptToken = wrapperPrefix?.at(-1)
  if (!wrapperPrefix || !scriptToken) {
    return null
  }
  const pathApi = args.platform === 'win32' ? path.win32 : path.posix
  let cwd: string | null | undefined
  const getCwd = async (): Promise<string | null> => {
    if (cwd === undefined) {
      cwd = await (args.readCwd ? args.readCwd(args.pid) : readProcessCwd(args.pid, args.platform))
    }
    return cwd
  }
  const resolvePath = async (token: string): Promise<string | null> => {
    if (pathApi.isAbsolute(token)) {
      return token
    }
    const processCwd = await getCwd()
    return processCwd ? pathApi.resolve(processCwd, token) : null
  }
  const scriptPath = await resolvePath(scriptToken)
  if (!scriptPath) {
    return null
  }
  const scriptStamp = await readFileIdentityStamp(scriptPath)
  if (!scriptStamp) {
    return null
  }
  const prefixArgs = [...wrapperPrefix]
  prefixArgs[prefixArgs.length - 1] = scriptPath
  const envFileArgs = collectRuntimeEnvFileArguments(prefixArgs.slice(0, -1))
  let envFileStamps: string[] | null = null
  if (envFileArgs !== null) {
    const stamps: string[] = []
    let allStampable = true
    for (const entry of envFileArgs) {
      const envFilePath = await resolvePath(entry.path)
      const stamp = envFilePath ? await readPathDependencyStamp(envFilePath) : null
      if (!envFilePath || !stamp) {
        allStampable = false
        break
      }
      stamps.push(stamp)
      if (entry.inline) {
        const original = prefixArgs[entry.argIndex]
        const equals = original.indexOf('=')
        prefixArgs[entry.argIndex] = `${original.slice(0, equals + 1)}${envFilePath}`
      } else {
        prefixArgs[entry.argIndex] = envFilePath
      }
    }
    if (allStampable) {
      envFileStamps = stamps
    }
  }
  return { prefixArgs, scriptStamp, envFileStamps }
}

export async function runForegroundIdentityProbe(args: {
  agent: TuiAgent
  executablePath: string
  probeArgs: readonly string[]
}): Promise<boolean | null> {
  const probe = getAgentExecutableIdentityProbe(args.agent)
  if (!probe) {
    return true
  }
  try {
    const env = await runCliFsReadsAsync(
      cliRuntimePathPairing(args.executablePath, { ...process.env })
    )
    const result = await runProcess(
      {
        program: args.executablePath,
        args: args.probeArgs,
        env,
        terminationBarrier: true,
        timeoutMs: FOREGROUND_PROBE_TIMEOUT_MS,
        maxOutputBytes: FOREGROUND_PROBE_MAX_OUTPUT_BYTES
      },
      'head'
    )
    if (result.timedOut) {
      return null
    }
    return result.code === 0 && probe.matchesOutput(`${result.stdout}\n${result.stderr}`)
  } catch {
    return null
  }
}
