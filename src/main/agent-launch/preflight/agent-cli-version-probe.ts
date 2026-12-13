import { access, constants, stat } from 'node:fs/promises'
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
import {
  agentCliMinimumVersion,
  type AgentCliMinimumVersionPolicy
} from './agent-cli-minimum-version'
import { isPermissionError } from '../../filesystem/permission-errors'
import type { ProcessSpec } from '@orca/process-host/process-spec'

function warnRefused(program: string, why: string, output = ''): void {
  const said = output.trim().replace(/\s+/g, ' ').slice(0, 200)
  console.warn(`[agent-cli-version] ${program} --version: ${why}${said ? `: ${said}` : ''}`)
}

/** Unknown versions permit launch; missing means the program never started, or (`anotherProgram`) that the file by its name is another tool; cwdAccessDenied, that it could not enter its cwd. */
export type AgentCliVersionCheck =
  | { status: 'ready'; version: string }
  | { status: 'tooOld'; version: string; minimumVersion: string }
  | { status: 'unknown' | 'cwdAccessDenied'; version: null }
  | { status: 'missing'; version: null; anotherProgram?: true }

export type AgentCliVersionInput = Pick<ProcessSpec, 'program' | 'cwd' | 'env'> & {
  operation?: StructuredAgentResolutionOperation
  timeoutMs?: number | null
  prefixArgs?: readonly string[]
}

/** `refused`: the program itself exited non-zero; not a timeout, an output cap, or a shell that could not run it. */
type AgentCliVersionRead = {
  version: string | null
  started?: false
  cwdAccessDenied?: true
  refused?: true
}

export type AgentCliVersionReader = (input: AgentCliVersionInput) => Promise<AgentCliVersionRead>

export async function checkAgentCliVersion(
  input: AgentCliVersionInput,
  minimumVersions: AgentCliMinimumVersionPolicy,
  read: AgentCliVersionReader = readAgentCliVersion,
  /** Every release of the agent answers `--version`, so a refusal is another tool by its name. */
  refusedVersionIsAnotherProgram = false
): Promise<AgentCliVersionCheck> {
  const { version, started, cwdAccessDenied, refused } = await read(input)
  if (version === null) {
    if (cwdAccessDenied) {
      return { status: 'cwdAccessDenied', version: null }
    }
    if (refused && refusedVersionIsAnotherProgram) {
      return { status: 'missing', version: null, anotherProgram: true }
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
  parseVersion: typeof parseCliVersion = parseCliVersion
): Promise<AgentCliVersionRead> {
  const { prefixArgs = [], operation, timeoutMs = 5_000, ...launch } = input
  assertStructuredAgentResolutionCurrent(operation)
  const spawnEnv = launch.env ?? process.env
  // A bare name the spawn's PATH lacks is an agent this host does not have, not a failed start.
  const absent = await bareCommandAbsentFromSpawnPath(
    launch.program,
    spawnEnv.PATH ?? spawnEnv.Path,
    launch.cwd ?? process.cwd(),
    operation?.signal
  )
  assertStructuredAgentResolutionCurrent(operation)
  if (absent) {
    return { version: null, started: false }
  }
  let result
  try {
    result = await runProcess({
      ...launch,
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
    const cwdAccessDenied = await cwdDenied(launch.cwd, error)
    assertStructuredAgentResolutionCurrent(operation)
    if (cwdAccessDenied) {
      warnRefused(input.program, `cannot enter its working directory (${String(error)})`)
      return { version: null, started: false, cwdAccessDenied }
    }
    warnRefused(input.program, `did not start (${String(error)})`)
    return { version: null, started: false }
  }
  assertStructuredAgentResolutionCurrent(operation)
  const output = `${result.stdout}\n${result.stderr}`
  if (result.timedOut || result.outputTruncated || result.code !== 0) {
    const why = result.timedOut
      ? 'timed out'
      : result.outputTruncated
        ? 'printed too much'
        : `exited ${result.code ?? result.signal}`
    warnRefused(input.program, why, output)
    // 126 and 127 are env's or the shell's own, e.g. a script whose interpreter PATH lacks.
    const ranToFailure =
      !result.timedOut && !result.outputTruncated && ![null, 126, 127].includes(result.code)
    return ranToFailure ? { version: null, refused: true } : { version: null }
  }
  const version = parseVersion(output)
  if (version === null) {
    warnRefused(input.program, 'printed no version', output)
    return { version: null }
  }
  return { version }
}

const versionRefusals = new Map<string, { stamp: string; refused: boolean }>()

/** Whether the file at `program` refuses `--version`; asked once per file and environment, as agent lists are read often. */
export async function agentCliRefusesVersion(input: AgentCliVersionInput): Promise<boolean> {
  const file = await stat(input.program).catch(() => null)
  if (!file) {
    return false
  }
  const env = input.env ?? process.env
  // Why the environment: it decides what the program finds (PATH) and how its runtime starts (NODE_OPTIONS).
  const stamp = [
    file.mtimeMs,
    file.size,
    JSON.stringify(Object.entries(env).sort()),
    ...(input.prefixArgs ?? [])
  ].join('\0')
  const known = versionRefusals.get(input.program)
  if (known?.stamp === stamp) {
    return known.refused
  }
  const seen = await readAgentCliVersion(input)
  const refused = seen.refused === true
  // A timeout or a failed start says nothing about the file, so the next read asks again.
  if (refused || seen.version !== null) {
    versionRefusals.set(input.program, { stamp, refused })
  }
  return refused
}
