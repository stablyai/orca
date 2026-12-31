import { access, constants } from 'node:fs/promises'
import { join, win32 } from 'node:path'
import {
  assertStructuredAgentResolutionCurrent,
  bareCommandAbsentFromSpawnPath,
  type StructuredAgentResolutionOperation
} from '../../native-chat/agent-launch/structured-agent-command-resolution'
import {
  compareAppVersions,
  parseCliVersion
} from '../../../shared/app-lifecycle/identity/app-version'
import { runProcess } from '@orca/process-host'
import { parseAntigravityCliVersion } from '../../antigravity/antigravity-cli-version'
import {
  agentCliMinimumVersion,
  type AgentCliMinimumVersionPolicy
} from './agent-cli-minimum-version'
import { isPermissionError } from '../../filesystem/permission-errors'
import type { ProcessSpec } from '@orca/process-host/process-spec'
import { windowsDiscovery } from '../../worker-thread-child-process/windows-discovery'
import {
  boundWindowsPathEnv,
  firstWindowsPathKey,
  isWindowsNoMemoryExitCode,
  windowsPathLength
} from '../../../shared/shell/launch/windows-path-budget'
import { isRunnableCommandAsync } from '../../../shared/shell/command-resolution/cli-fs-reads'
import { withCliRuntimeOnPathAsync } from '../../../shared/shell/command-resolution/node-cli-command-async-resolution'
import { stripWindowsPathQuotes } from '../../../shared/shell/command-resolution/node-cli-command-resolution'
import { readWindowsDiscoveryPath } from '../../pty/environment/windows-app-path'

const EXPLICIT_WINDOWS_EXEC_EXT = /\.(com|exe|cmd|bat)$/i

async function resolveBareWindowsDiscoveryProgram(
  program: string,
  pathEnv: string | undefined,
  signal?: AbortSignal
): Promise<string | null> {
  // Match Process Host (windows-path-executable.ts): absolute PATH entries only,
  // native .com/.exe for extensionless bare names, and literal names for explicit extensions.
  const names = EXPLICIT_WINDOWS_EXEC_EXT.test(program)
    ? [program]
    : [`${program}.com`, `${program}.exe`]
  if (!pathEnv) {
    return null
  }
  for (const rawEntry of pathEnv.split(';')) {
    const dir = stripWindowsPathQuotes(rawEntry.trim()).trim()
    if (!dir || !win32.isAbsolute(dir)) {
      continue
    }
    for (const name of names) {
      const candidate = join(dir, name)
      if (await isRunnableCommandAsync('win32', candidate, { signal })) {
        return candidate
      }
    }
  }
  return null
}

function warnRefused(program: string, why: string, output = ''): void {
  const said = output.trim().replace(/\s+/g, ' ').slice(0, 200)
  console.warn(`[agent-cli-version] ${program} --version: ${why}${said ? `: ${said}` : ''}`)
}

/** Unknown versions permit launch; missing means the program never started; cwdAccessDenied, that it could not enter its cwd. */
export type AgentCliVersionCheck =
  | { status: 'ready'; version: string }
  | { status: 'tooOld'; version: string; minimumVersion: string }
  | { status: 'unknown' | 'missing' | 'cwdAccessDenied'; version: null }

export type AgentCliVersionInput = Pick<ProcessSpec, 'program' | 'cwd' | 'env'> & {
  agent?: string
  operation?: StructuredAgentResolutionOperation
  timeoutMs?: number | null
  prefixArgs?: readonly string[]
}

/** `refused`: the program ran and exited non-zero; not a timeout, an output cap, or a shell that could not run it. */
export type AgentCliVersionReader = (
  input: AgentCliVersionInput
) => Promise<{ version: string | null; started?: false; cwdAccessDenied?: true; refused?: true }>

export async function checkAgentCliVersion(
  input: AgentCliVersionInput,
  minimumVersions: AgentCliMinimumVersionPolicy,
  read: AgentCliVersionReader = readAgentCliVersion
): Promise<AgentCliVersionCheck> {
  const { version, started, cwdAccessDenied } = await read(input)
  if (version === null) {
    if (cwdAccessDenied) {
      return { status: 'cwdAccessDenied', version: null }
    }
    return { status: started === false ? 'missing' : 'unknown', version: null }
  }
  const minimumVersion = agentCliMinimumVersion(version, minimumVersions)
  if (minimumVersion !== null && compareAppVersions(version, minimumVersion) < 0) {
    warnRefused(input.program, `${version} is older than ${minimumVersion}`)
    return { status: 'tooOld', version, minimumVersion }
  }
  console.info(`[agent-cli-version] ${input.program} --version: ${version} is supported`)
  return { status: 'ready', version }
}

export function launchableRelease(check: AgentCliVersionCheck): boolean {
  return check.status === 'ready' || check.status === 'unknown'
}

/** A spawn's chdir runs before exec, so a denied spawn in an unsearchable cwd is the folder's fault. */
async function cwdDenied(cwd: string | undefined, spawnError: unknown): Promise<boolean> {
  if (!cwd || !isPermissionError(spawnError)) {
    return false
  }
  return access(cwd, constants.X_OK).then(() => false, isPermissionError)
}

export async function readAgentCliVersion(
  input: AgentCliVersionInput,
  parseVersion?: typeof parseCliVersion
): ReturnType<AgentCliVersionReader> {
  const { agent, prefixArgs = [], operation, timeoutMs = 5_000, ...launch } = input
  assertStructuredAgentResolutionCurrent(operation)
  const windows = process.platform === 'win32'
  const sourceEnv = launch.env ?? process.env
  let spawnEnv = windows ? { ...sourceEnv } : sourceEnv
  const rawPathKey = windows ? firstWindowsPathKey(sourceEnv) : undefined
  const discoveryPath = windows
    ? (readWindowsDiscoveryPath(sourceEnv, 'win32', rawPathKey) ??
      (rawPathKey ? sourceEnv[rawPathKey] : undefined))
    : undefined
  boundWindowsPathEnv(spawnEnv)
  const pathKey = windows ? firstWindowsPathKey(spawnEnv) : undefined
  const spawnPath = pathKey ? spawnEnv[pathKey] : (spawnEnv.PATH ?? spawnEnv.Path)
  let program = launch.program
  if (windows && discoveryPath !== spawnPath && !/[\\/]/.test(program)) {
    // Budgeted child PATH may drop tail directories; resolve bare commands against the full OS PATH.
    const found = await resolveBareWindowsDiscoveryProgram(
      program,
      discoveryPath,
      operation?.signal
    )
    assertStructuredAgentResolutionCurrent(operation)
    if (!found || !win32.isAbsolute(found)) {
      return { version: null, started: false }
    }
    program = found
    spawnEnv = await withCliRuntimeOnPathAsync(found, spawnEnv, {
      platform: 'win32',
      signal: operation?.signal
    })
    assertStructuredAgentResolutionCurrent(operation)
    boundWindowsPathEnv(spawnEnv)
  } else {
    // A bare name the spawn's PATH lacks is an agent this host does not have, not a failed start.
    const absent = await bareCommandAbsentFromSpawnPath(
      program,
      spawnPath,
      launch.cwd ?? process.cwd(),
      operation?.signal
    )
    assertStructuredAgentResolutionCurrent(operation)
    if (absent) {
      return { version: null, started: false }
    }
  }
  const effectivePathLength = windows ? windowsPathLength(spawnEnv) : null
  const warn = (why: string, output = ''): void =>
    warnRefused(
      input.program,
      windows ? `${why} (effective PATH length=${effectivePathLength ?? 'unknown'} chars)` : why,
      output
    )
  let result
  try {
    result = await (windowsDiscovery?.runVersion ?? runProcess)({
      ...launch,
      program,
      ...(windows ? { env: spawnEnv } : {}),
      args: [...prefixArgs, '--version'],
      terminationBarrier: true,
      signal: operation?.signal,
      timeoutMs:
        timeoutMs === null
          ? null
          : Math.max(
              1,
              Math.min(
                timeoutMs,
                operation?.deadline === undefined ? Infinity : operation.deadline - Date.now()
              )
            ),
      maxOutputBytes: 4_096,
      killOnOutputLimit: true
    })
  } catch (error) {
    if (
      windowsDiscovery &&
      !(error instanceof Error && 'syscall' in error && String(error.syscall).startsWith('spawn'))
    ) {
      assertStructuredAgentResolutionCurrent(operation)
      warn('version probe unavailable')
      return { version: null }
    }
    const cwdAccessDenied = await cwdDenied(launch.cwd, error)
    assertStructuredAgentResolutionCurrent(operation)
    if (cwdAccessDenied) {
      warn(`cannot enter its working directory (${String(error)})`)
      return { version: null, started: false, cwdAccessDenied }
    }
    warn(`did not start (${String(error)})`)
    return { version: null, started: false }
  }
  assertStructuredAgentResolutionCurrent(operation)
  const output = `${result.stdout}\n${result.stderr}`
  if (result.timedOut || result.outputTruncated || result.code !== 0) {
    const why = result.timedOut
      ? 'timed out'
      : result.outputTruncated
        ? 'printed too much'
        : windows && isWindowsNoMemoryExitCode(result.code)
          ? `exited ${result.code} (0xC0000017 STATUS_NO_MEMORY; check PATH length against the Windows 32,767-character limit)`
          : `exited ${result.code ?? result.signal}`
    warn(why, output)
    // 126 and 127 (cmd.exe: 9009) are env's or the shell's own, e.g. a script whose interpreter PATH lacks.
    const ranToFailure =
      !result.timedOut &&
      !result.outputTruncated &&
      ![null, 126, 127, 9009].includes(result.code) &&
      !isWindowsNoMemoryExitCode(result.code)
    return ranToFailure ? { version: null, refused: true } : { version: null }
  }
  const parse =
    parseVersion ?? (agent === 'antigravity' ? parseAntigravityCliVersion : parseCliVersion)
  const version = parse(output)
  if (version === null) {
    warn('printed no version', output)
    return { version: null }
  }
  return { version }
}
