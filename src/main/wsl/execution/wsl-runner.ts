import { addWslEnvKeys } from '../../../shared/shell/wsl/wsl-env'
import { scrubProjectSecretEnv } from '../../credentials/project-secrets/project-runtime-secret-env'
import {
  commandLineLength,
  MAX_COMMAND_LINE_CHARS
} from '../../../shared/shell/launch/windows-command-line-budget'
import { runProcess } from '@orca/process-host'
import { awaitWithinDeadline } from '#shared/concurrency/promise-timeout-fallback'
import { resolveWslInteropSpawnCwdAsync } from './wsl-interop-spawn-directory'
import { buildWslExecArgs } from '../../../shared/shell/wsl/wsl-login-shell-command'
import {
  getWslGuestEnvironment,
  peekWslGuestEnvironment,
  type WslGuestEnvironment
} from './wsl-guest-environment'
import { resolveWslExecutablePathAsync } from './wsl-executable-path'
import { isWslHostFailureExitCode } from './wsl-process-failure'
import { mayStartWslExec } from '../discovery/wsl-background-exec-gate'
import { signalWslDistroLaunched } from '../discovery/wsl-distro-launch-signal'
import {
  doubtWslDistroRunning,
  recordWslDistroMayHaveStopped,
  wslDistroMayHaveStoppedAt
} from '../discovery/wsl-distro-stop-window'
import {
  activeWslDefaultUserActDistro,
  isWslUserActRevokedFor,
  noteActiveWslUserActLaunched,
  revokeActiveWslUserAct,
  UNRESOLVED_WSL_DEFAULT_ACT_DISTRO
} from '../discovery/wsl-user-act-scope'

/** Shared WSL argv/environment/payload rules; argv goes through buildWslExecArgs. */

/** Choose login PATH needs explicitly; separating this from failure handling avoids contradictory lane/opt-out flags. */
export type WslLoginPath =
  /** The command reads $HOME or absolute paths only. No probe. */
  | 'none'
  /** Use the cached login PATH when there is one; run anyway when there is not. */
  | 'preferred'

/** A script requires runner-selected shell handling; binary programs pass directly as argv. */
export type WslCommand =
  | {
      program: string
      args?: readonly string[]
      script?: never
      shell?: never
    }
  | {
      script: string
      args?: readonly string[]
      program?: never
      /** Defaults to sh (often dash); callers using [[ ]] or process substitution must explicitly request bash (#14292). */
      shell?: 'sh' | 'bash'
    }

export type WslSpec = WslCommand & {
  /** Undefined selects the distro's default. */
  distro?: string
  /** Guest user; undefined runs as the distro's default user. */
  user?: 'root'
  /** Callers must explicitly choose PATH policy to avoid hidden lookup assumptions. */
  loginPath: WslLoginPath
  /** Guest (POSIX) path. */
  cwd?: string
  /** Host variables to propagate into the guest; sets WSLENV automatically. */
  env?: Readonly<Record<string, string>>
  envToDelete?: readonly string[]
  timeoutMs?: number
  maxOutputBytes?: number
  signal?: AbortSignal
  /** Asked right before each wsl.exe start (PATH probe, command); false skips it, so a stopped distro stays stopped. */
  canStart?: () => Promise<boolean>
  /** Guest stdin, so secrets stay off the command line; the command must fit argv delivery. */
  input?: string
}

export type WslResult = {
  /** False means preferred PATH was unavailable: tool lookup is unverifiable, never absent (#9725). none always reports true and must only serve callers independent of login PATH. */
  environmentResolved: boolean
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
  /** True when stdout or stderr hit `maxOutputBytes` and was clipped. */
  outputTruncated?: boolean
}

export const DEFAULT_WSL_TIMEOUT_MS = 30_000

function assertGuestPath(cwd: string): void {
  // Reject mistaken Windows cwd rather than silently mask the upstream error.
  if (!cwd.startsWith('/')) {
    throw new Error(`WSL cwd must be a guest path, received ${cwd}`)
  }
}

/** Use `script` to run a script; a command line here is the thing being prevented. */
function assertNotShellString(program: string): void {
  // --exec preserves spaced paths; reject shell metacharacters, not whitespace alone.
  if (/[;&|<>$`\n\r]/.test(program) || /^\S+\s+-/.test(program)) {
    throw new Error(`WSL program must be a single binary, received ${program}`)
  }
  // name=value after env is another assignment; no program means environment disclosure and exit 0.
  if (program.includes('=')) {
    throw new Error(`WSL program must not look like an assignment, received ${program}`)
  }
}

/** Always request UTF-8 for wsl.exe's own error messages; default UTF-16 would corrupt stderr even when guest output is ASCII (#9010). */
function buildHostEnv(env: WslSpec['env'], envToDelete?: readonly string[]): NodeJS.ProcessEnv {
  const merged: NodeJS.ProcessEnv = { ...process.env }
  let hasWslEnvOverride = false
  if (process.platform === 'win32') {
    const overridden = new Set([...Object.keys(env ?? {}), 'WSL_UTF8'].map((k) => k.toUpperCase()))
    hasWslEnvOverride = overridden.has('WSLENV')
    for (const key of Object.keys(merged)) {
      const upper = key.toUpperCase()
      if (overridden.has(upper)) {
        delete merged[key]
      } else if (key !== 'WSLENV' && upper === 'WSLENV') {
        merged.WSLENV ??= merged[key]
        delete merged[key]
      }
    }
    const seenUpper = new Set<string>(['WSL_UTF8'])
    for (const [key, value] of Object.entries(env ?? {})) {
      const upper = key.toUpperCase()
      // Keep all supplied lists until addWslEnvKeys combines their entries.
      if (upper === 'WSLENV' || !seenUpper.has(upper)) {
        merged[key] = value
        seenUpper.add(upper)
      }
    }
    merged.WSL_UTF8 = '1'
  } else {
    Object.assign(merged, env, { WSL_UTF8: '1' })
  }
  // Exclude path-shaped and interop control variables from WSLENV translation.
  const crossable = Object.keys(env ?? {}).filter(
    (key) => !['PATH', 'HOME', 'TMP', 'TEMP', 'WSLENV', 'WSL_UTF8'].includes(key.toUpperCase())
  )
  if (crossable.length > 0 || hasWslEnvOverride) {
    addWslEnvKeys(merged, crossable)
  }
  scrubProjectSecretEnv(merged, envToDelete)
  return merged
}

/** cd inside the guest; runProcess cwd is Windows-side and must never receive guest/UNC paths. */
function withGuestCwd(cwd: string | undefined, argv: readonly string[]): string[] {
  if (!cwd) {
    return [...argv]
  }
  assertGuestPath(cwd)
  // exec without operands succeeds doing nothing; reject empty commands.
  if (argv.length === 0) {
    throw new Error('WSL invocation has no command to run')
  }
  return ['sh', '-c', 'cd "$1" || exit 1; shift; exec "$@"', 'orca-wsl', cwd, ...argv]
}

/** `<shell> -c`/`-s` for a script, otherwise the program itself. */
function guestCommandArgv(spec: WslSpec, delivery: 'argv' | 'stdin'): string[] {
  if (spec.script === undefined) {
    return [spec.program, ...(spec.args ?? [])]
  }
  const shell = spec.shell ?? 'sh'
  // `--` keeps positional args starting at $1 under both forms.
  return delivery === 'stdin'
    ? [shell, '-s', '--', ...(spec.args ?? [])]
    : [shell, '-c', spec.script, '--', ...(spec.args ?? [])]
}

/** Shell-free argv, with the cached environment applied when one is available. */
function buildGuestArgv(
  environment: WslGuestEnvironment | null,
  spec: WslSpec,
  delivery: 'argv' | 'stdin'
): string[] {
  const command = guestCommandArgv(spec, delivery)
  const argv = environment
    ? [environment.envBinary, `PATH=${environment.path}`, `HOME=${environment.home}`, ...command]
    : command
  return withGuestCwd(spec.cwd, argv)
}

async function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T | null> {
  if (!signal) {
    return promise
  }
  if (signal.aborted) {
    return null
  }
  let onAbort: (() => void) | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<null>((resolve) => {
        onAbort = () => resolve(null)
        signal.addEventListener('abort', onAbort, { once: true })
      })
    ])
  } finally {
    if (onAbort) {
      signal.removeEventListener('abort', onAbort)
    }
  }
}

function notStartedResult(environmentResolved: boolean, timedOut = false): WslResult {
  return {
    environmentResolved,
    code: null,
    stdout: '',
    stderr: '',
    timedOut,
    outputTruncated: false
  }
}

function noteWslRunOutcome(
  distro: string | undefined,
  result: { code: number | null; timedOut: boolean; stdout: string; stderr: string },
  aborted: boolean,
  runStartedAt: number
): void {
  const effective = distro?.trim() || activeWslDefaultUserActDistro()
  const hostFailure = isWslHostFailureExitCode(result.code)
  if (hostFailure || (result.code === null && !result.timedOut && !aborted)) {
    if (effective === UNRESOLVED_WSL_DEFAULT_ACT_DISTRO) {
      revokeActiveWslUserAct(effective)
    } else if (effective) {
      recordWslDistroMayHaveStopped(effective, { notify: true })
    }
    return
  }
  if (result.code === null) {
    return
  }
  if (effective === UNRESOLVED_WSL_DEFAULT_ACT_DISTRO) {
    if (!isWslUserActRevokedFor(undefined)) {
      noteActiveWslUserActLaunched(effective)
    }
    return
  }
  if (effective && result.code !== 0 && !result.stdout && !result.stderr) {
    doubtWslDistroRunning(effective)
  }
  if (!effective || wslDistroMayHaveStoppedAt(effective) < runStartedAt) {
    // Any run starts its distro; a background gate must stop holding "stopped" for it.
    noteActiveWslUserActLaunched(effective, { signaled: true })
    signalWslDistroLaunched(effective)
  }
}

/** Missing preferred login PATH is nonfatal: use distro defaults and return environmentResolved=false. */
export async function runWslProcess(spec: WslSpec): Promise<WslResult> {
  if (spec.program !== undefined) {
    assertNotShellString(spec.program)
  }
  if (spec.cwd) {
    assertGuestPath(spec.cwd)
  }
  const wantsEnvironment = spec.loginPath === 'preferred'
  if (spec.signal?.aborted) {
    return notStartedResult(!wantsEnvironment)
  }
  const deadline = Date.now() + (spec.timeoutMs ?? DEFAULT_WSL_TIMEOUT_MS)
  // canStart may take longer than the whole run has; a command started then is only killed.
  const isTooLate = (): boolean => Date.now() >= deadline
  // Neither lookup has a limit of its own.
  const lookups = await raceWithAbort(
    awaitWithinDeadline(
      Promise.all([resolveWslExecutablePathAsync(), resolveWslInteropSpawnCwdAsync()]),
      deadline,
      Date.now
    ),
    spec.signal
  )
  if (spec.signal?.aborted || !lookups?.ok) {
    return notStartedResult(!wantsEnvironment, !spec.signal?.aborted)
  }
  // Use stable Windows cwd: inherited worktrees can disappear and break all later spawns (#16463). Guest cd stays inside.
  const [program, hostCwd] = lookups.value

  // Enforce the exec gate automatically if an enclosing user act was revoked mid-act.
  const checkCanStart = (): Promise<boolean> | boolean => {
    if (spec.canStart) {
      return spec.canStart()
    }
    return isWslUserActRevokedFor(spec.distro) ? mayStartWslExec(spec.distro) : true
  }

  const mayProbe =
    !wantsEnvironment ||
    peekWslGuestEnvironment(spec.distro) !== undefined ||
    (await checkCanStart())
  if (spec.signal?.aborted || !mayProbe || isTooLate()) {
    return notStartedResult(!wantsEnvironment, !spec.signal?.aborted && isTooLate())
  }

  // Reserve at least half the remaining budget for the actual command; cap probing at 4s.
  const remainingForProbe = deadline - Date.now()
  const probeBudgetMs = Math.max(1, Math.min(4_000, Math.floor(remainingForProbe / 2)))
  const environment = wantsEnvironment
    ? await raceWithAbort(
        getWslGuestEnvironment(spec.distro, probeBudgetMs, { program, cwd: hostCwd }),
        spec.signal
      )
    : null
  const mayStart = spec.signal?.aborted || (await checkCanStart())
  if (spec.signal?.aborted || !mayStart || isTooLate()) {
    return notStartedResult(
      !wantsEnvironment || environment !== null,
      !spec.signal?.aborted && isTooLate()
    )
  }

  // Never fall back to a blocking login shell after probe failure (#14288); use default PATH. Measure the complete argv including env before choosing transport.
  const argvForm = buildGuestArgv(environment, spec, 'argv')
  // Windows counts executable, distro and --exec prefix in the same command-line budget.
  const fullLine = [program, ...buildWslExecArgs(spec.distro, argvForm, { user: spec.user })]
  // Prefer argv to preserve stdin; oversized unbounded hooks must use stdin or fail to spawn.
  const delivery: 'argv' | 'stdin' =
    spec.script !== undefined && commandLineLength(fullLine) > MAX_COMMAND_LINE_CHARS
      ? 'stdin'
      : 'argv'
  if (delivery === 'stdin' && spec.input !== undefined) {
    throw new Error('WSL script is too long to run beside stdin input')
  }
  const argv = delivery === 'argv' ? argvForm : buildGuestArgv(environment, spec, 'stdin')

  // Probe and command share one deadline; never add an independent probe timeout.
  const remainingMs = Math.max(1, deadline - Date.now())
  const runStartedAt = performance.now()
  const result = await runProcess({
    program,
    args: buildWslExecArgs(spec.distro, argv, { user: spec.user }),
    cwd: hostCwd,
    env: buildHostEnv(spec.env, spec.envToDelete),
    input: delivery === 'stdin' ? spec.script : spec.input,
    timeoutMs: remainingMs,
    maxOutputBytes: spec.maxOutputBytes,
    signal: spec.signal,
    // Root-only kill leaves wsl.exe's Windows-side children (conhost) behind on a wedged distro.
    terminationBarrier: true
  })
  noteWslRunOutcome(spec.distro, result, spec.signal?.aborted === true, runStartedAt)

  return {
    environmentResolved: !wantsEnvironment || environment !== null,
    code: result.code,
    stdout: result.stdout,
    stderr: result.stderr,
    timedOut: result.timedOut,
    outputTruncated: result.outputTruncated ?? false
  }
}
