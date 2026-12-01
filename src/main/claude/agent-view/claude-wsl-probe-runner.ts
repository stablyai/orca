import { randomUUID } from 'node:crypto'
import { access } from 'node:fs/promises'
import { toWindowsWslPath } from '../../../shared/file-access/wsl-paths'
import { createWslProcessGroupTermination } from '../../git/command-runner/process-capture/wsl-process-group-termination'
import {
  resolveWslDefaultDistro,
  UNRESOLVED_WSL_DEFAULT
} from '../../wsl/discovery/wsl-default-distro'
import { runWslProcess } from '../../wsl/execution/wsl-runner'

const WSL_9P_CHECK_TIMEOUT_MS = 2_000
const MAX_IN_FLIGHT_WSL_9P_TOTAL = 2

export type WslSideloadProbeResult = {
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
  skipped?: boolean
}

type Wsl9pGateState = {
  stalledByHost: Map<string, number>
  totalInFlight: number
}

const wsl9pGates = new WeakMap<object, Wsl9pGateState>()

function gateFor(key: object): Wsl9pGateState {
  let state = wsl9pGates.get(key)
  if (!state) {
    state = { stalledByHost: new Map(), totalInFlight: 0 }
    wsl9pGates.set(key, state)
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
 * Bound in-flight WSL 9P folder checks so a stalled share neither leaks unbounded native fs ops nor
 * starves healthy local probes when its slot is cancelled or times out.
 */
export async function checkWslFolderExistsBounded(
  gateKey: object,
  hostKey: string,
  check: () => Promise<boolean>,
  signal?: AbortSignal,
  timeoutMs = WSL_9P_CHECK_TIMEOUT_MS
): Promise<boolean> {
  if (signal?.aborted) {
    return false
  }
  const state = gateFor(gateKey)
  if (
    (state.stalledByHost.get(hostKey) ?? 0) > 0 ||
    state.totalInFlight >= MAX_IN_FLIGHT_WSL_9P_TOTAL
  ) {
    return false
  }
  state.totalInFlight++
  let settled = false
  let markedStalled = false
  const release = (): void => {
    if (settled) {
      return
    }
    settled = true
    state.totalInFlight = Math.max(0, state.totalInFlight - 1)
    if (markedStalled) {
      const next = (state.stalledByHost.get(hostKey) ?? 1) - 1
      if (next <= 0) {
        state.stalledByHost.delete(hostKey)
      } else {
        state.stalledByHost.set(hostKey, next)
      }
    }
  }
  const markStalled = (): void => {
    if (!settled && !markedStalled) {
      markedStalled = true
      state.stalledByHost.set(hostKey, (state.stalledByHost.get(hostKey) ?? 0) + 1)
    }
  }
  // Release BEFORE the raced promise settles so a back-to-back healthy check never collides with itself.
  const raw = check().then(
    (present) => {
      release()
      return present
    },
    () => {
      release()
      return false
    }
  )
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  try {
    return await Promise.race([
      raw,
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => {
          markStalled()
          resolve(false)
        }, timeoutMs)
        timer.unref?.()
        if (signal) {
          onAbort = () => {
            markStalled()
            resolve(false)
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
  createTermination?: typeof createWslProcessGroupTermination
}

/** Run a WSL sideload probe under Orca's WSL process-group termination barrier so timeouts and aborts confirm guest group death before settling. */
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
  const termination = createTermination(resolvedDistro)
  const loginTerminationBarrier = createTermination(resolvedDistro)
  const skipMarker = `__ORCA_WSL_PROBE_SKIPPED_${randomUUID().replaceAll('-', '')}__`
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
