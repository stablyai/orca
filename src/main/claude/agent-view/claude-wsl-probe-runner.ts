import { randomUUID } from 'node:crypto'
import { access } from 'node:fs/promises'
import { delimiter, dirname, isAbsolute, resolve } from 'node:path'
import { resolveExecutableCommandAsync } from '../../../shared/shell/command-resolution/node-cli-command-async-resolution'
import { toWindowsWslPath } from '../../../shared/file-access/wsl-paths'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import {
  createWslProcessGroupTermination,
  type WslProcessGroupTerminationOptions
} from '../../git/command-runner/process-capture/wsl-process-group-termination'
import {
  resolveWslDefaultDistro,
  UNRESOLVED_WSL_DEFAULT
} from '../../wsl/discovery/wsl-default-distro'
import { runWslProcess } from '../../wsl/execution/wsl-runner'
import type { ClaudeCliFlagSupport } from '../cli-capabilities/claude-cli-flag-support'

const PREPARATION_CHECK_TIMEOUT_MS = 2_000
const MAX_ACTIVE_PREP_CHECKS = 2
// Hard O(1) ceiling across distinct stalled mounts/shares so adversarial bursts never accumulate native fs ops.
const MAX_TOTAL_UNSETTLED_PREP_CHECKS = 8

export type WslSideloadProbeResult = {
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
  skipped?: boolean
}

export type BoundedPreparationOutcome<T> = { kind: 'ok'; value: T } | { kind: 'aborted' }

type PrepGateState = {
  stalledByBucket: Map<string, number>
  activeInFlight: number
  totalUnsettled: number
}

const prepGates = new WeakMap<ClaudeCliFlagSupport, PrepGateState>()

function gateFor(key: ClaudeCliFlagSupport): PrepGateState {
  let state = prepGates.get(key)
  if (!state) {
    state = { stalledByBucket: new Map(), activeInFlight: 0, totalUnsettled: 0 }
    prepGates.set(key, state)
  }
  return state
}

const PRE_EXEC_CONFIG_DIR_GUARD_SCRIPT = [
  'if [ ! -d "$1" ]; then',
  '  printf "%s\\n" "$2"',
  '  exit 0',
  'fi',
  'shift 2',
  'exec "$@"'
].join('\n')

/**
 * Bound in-flight filesystem/PATH preparation checks so stalled local/network mounts or WSL 9P
 * shares neither accumulate unbounded native I/O nor starve healthy probe slots on cancel/timeout.
 */
export async function runBoundedPreparationCheck<T>(
  gateKey: ClaudeCliFlagSupport,
  _scope: 'local' | 'wsl',
  bucketKey: string,
  check: () => Promise<T>,
  signal?: AbortSignal,
  timeoutMs = PREPARATION_CHECK_TIMEOUT_MS
): Promise<BoundedPreparationOutcome<T>> {
  if (signal?.aborted) {
    return { kind: 'aborted' }
  }
  const state = gateFor(gateKey)
  if (
    (state.stalledByBucket.get(bucketKey) ?? 0) > 0 ||
    state.activeInFlight >= MAX_ACTIVE_PREP_CHECKS ||
    state.totalUnsettled >= MAX_TOTAL_UNSETTLED_PREP_CHECKS
  ) {
    return { kind: 'aborted' }
  }
  state.activeInFlight++
  state.totalUnsettled++
  let settled = false
  let markedStalled = false
  const release = (): void => {
    if (settled) {
      return
    }
    settled = true
    state.totalUnsettled = Math.max(0, state.totalUnsettled - 1)
    if (markedStalled) {
      const nextBucket = (state.stalledByBucket.get(bucketKey) ?? 1) - 1
      if (nextBucket <= 0) {
        state.stalledByBucket.delete(bucketKey)
      } else {
        state.stalledByBucket.set(bucketKey, nextBucket)
      }
    } else {
      state.activeInFlight = Math.max(0, state.activeInFlight - 1)
    }
  }
  const markStalled = (): void => {
    if (!settled && !markedStalled) {
      markedStalled = true
      state.activeInFlight = Math.max(0, state.activeInFlight - 1)
      state.stalledByBucket.set(bucketKey, (state.stalledByBucket.get(bucketKey) ?? 0) + 1)
    }
  }
  // Release BEFORE the raced promise settles so back-to-back healthy checks never collide.
  const raw: Promise<BoundedPreparationOutcome<T>> = check().then(
    (value) => {
      release()
      return { kind: 'ok', value }
    },
    () => {
      release()
      return { kind: 'aborted' }
    }
  )
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  try {
    return await Promise.race([
      raw,
      new Promise<BoundedPreparationOutcome<T>>((resolve) => {
        timer = setTimeout(() => {
          markStalled()
          resolve({ kind: 'aborted' })
        }, timeoutMs)
        timer.unref?.()
        if (signal) {
          onAbort = () => {
            markStalled()
            resolve({ kind: 'aborted' })
          }
          signal.addEventListener('abort', onAbort, { once: true })
        }
      })
    ])
  } finally {
    clearTimeout(timer)
    if (signal && onAbort) {
      signal.removeEventListener('abort', onAbort)
    }
  }
}

/** Group sibling folders on the same local/network mount into one preparation quarantine bucket. */
export function localPreparationBucketForPath(targetPath: string): string {
  const uncMatch = /^(\\\\[^\\]+\\[^\\]+)/.exec(targetPath)
  if (uncMatch) {
    return `local-fs:${uncMatch[1].toLowerCase()}`
  }
  const winDriveMatch = /^([A-Za-z]:[\\/][^\\/]+)/.exec(targetPath)
  if (winDriveMatch) {
    return `local-fs:${winDriveMatch[1].replace(/\//g, '\\').toLowerCase()}`
  }
  const posixMountMatch = /^(\/(?:mnt|Volumes|media)\/[^/]+|\/run\/media\/[^/]+\/[^/]+)/.exec(
    targetPath
  )
  if (posixMountMatch) {
    return `local-fs:${posixMountMatch[1]}`
  }
  return `local-fs:${dirname(targetPath)}`
}

/** Resolve a local probe command on PATH or relative to cwd without blocking main. */
export async function resolveLocalProbeCommand(
  command: string,
  options: { cwd: string; env: Record<string, string> }
): Promise<string | null> {
  const target =
    /[\\/]/.test(command) && !isAbsolute(command) && !command.startsWith('~')
      ? resolve(options.cwd, command)
      : command
  const rawPath = options.env.PATH ?? options.env.Path
  const normalizedPath =
    rawPath !== undefined
      ? rawPath
          .split(delimiter)
          .map((entry) => {
            if (!entry) {
              return options.cwd
            }
            return isAbsolute(entry) || entry.startsWith('~') ? entry : resolve(options.cwd, entry)
          })
          .join(delimiter)
      : undefined
  return resolveExecutableCommandAsync(target, {
    pathEnv: normalizedPath,
    homePath: options.env.HOME ?? options.env.USERPROFILE
  })
}

/** Check guest config folder presence over the 9P share without spawning wsl.exe; caller must verify the distro is running first. */
export async function wslGuestFolderExists(
  distro: string | undefined,
  guestPath: string
): Promise<boolean> {
  if (process.platform !== 'win32') {
    return false
  }
  const resolved = distro?.trim() || (await resolveWslDefaultDistro())
  if (!resolved || resolved === UNRESOLVED_WSL_DEFAULT) {
    return false
  }
  return access(toWindowsWslPath(guestPath, resolved)).then(
    () => true,
    () => false
  )
}

export type WslSideloadProbeDeps = {
  runWsl?: typeof runWslProcess
  resolveDefaultDistro?: typeof resolveWslDefaultDistro
  createTermination?: (
    distro: string,
    options?: WslProcessGroupTerminationOptions
  ) => ReturnType<typeof createWslProcessGroupTermination>
}

/**
 * Run a WSL sideload probe under Orca's WSL process-group termination barrier so timeouts and
 * aborts confirm guest group death before settling. Optional probes skip cleanly rather than
 * launching unowned guest processes when `setsid --wait` is unavailable in the distro.
 */
export async function runWslSideloadProbe(
  options: {
    distro?: string
    cwd: string
    program: string
    args: readonly string[]
    env: Record<string, string>
    timeoutMs: number
    maxOutputBytes: number
    configDirToCheck?: string
    signal?: AbortSignal
  },
  deps: WslSideloadProbeDeps = {}
): Promise<WslSideloadProbeResult> {
  if (options.signal?.aborted) {
    return { code: null, stdout: '', stderr: '', timedOut: false, skipped: true }
  }
  const resolveDefault = deps.resolveDefaultDistro ?? resolveWslDefaultDistro
  const resolvedDistro = options.distro?.trim() || (await resolveDefault())
  if (!resolvedDistro || resolvedDistro === UNRESOLVED_WSL_DEFAULT || options.signal?.aborted) {
    return { code: null, stdout: '', stderr: '', timedOut: false, skipped: true }
  }
  const createTermination = deps.createTermination ?? createWslProcessGroupTermination
  const skipMarker = `__ORCA_WSL_PROBE_SKIPPED_${randomUUID().replaceAll('-', '')}__`
  const termination = createTermination(resolvedDistro, {
    unsupportedGroupScript: `printf '%s\\n' ${quotePosixShell(skipMarker)}; exit 0`
  })
  const loginTerminationBarrier = createTermination(resolvedDistro, {
    unsupportedGroupScript: 'exit 125'
  })
  const guestCommand = options.configDirToCheck
    ? [
        'sh',
        '-c',
        PRE_EXEC_CONFIG_DIR_GUARD_SCRIPT,
        'orca-wsl-sideload-probe',
        options.configDirToCheck,
        skipMarker,
        options.program,
        ...options.args
      ]
    : [options.program, ...options.args]
  const wrapped = termination.wrapGuestArgs(guestCommand)
  const result = await (deps.runWsl ?? runWslProcess)({
    distro: resolvedDistro,
    loginPath: 'preferred',
    cwd: options.cwd,
    program: wrapped[0],
    args: wrapped.slice(1),
    env: options.env,
    timeoutMs: options.timeoutMs,
    maxOutputBytes: options.maxOutputBytes,
    signal: options.signal,
    terminationBarrier: termination,
    loginTerminationBarrier
  })
  const stderr = termination.stripControlOutput(result.stderr)
  if (result.stdout.includes(skipMarker)) {
    return { code: null, stdout: '', stderr: '', timedOut: false, skipped: true }
  }
  return {
    code: result.timedOut ? null : result.code,
    stdout: result.stdout,
    stderr,
    timedOut: result.timedOut
  }
}
