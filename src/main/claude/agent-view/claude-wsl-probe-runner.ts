import { randomUUID } from 'node:crypto'
import { access } from 'node:fs/promises'
import { toWindowsWslPath } from '../../../shared/file-access/wsl-paths'
import { createWslProcessGroupTermination } from '../../git/command-runner/process-capture/wsl-process-group-termination'
import {
  resolveWslDefaultDistro,
  UNRESOLVED_WSL_DEFAULT
} from '../../wsl/discovery/wsl-default-distro'
import { runWslProcess } from '../../wsl/execution/wsl-runner'

export type WslSideloadProbeResult = {
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
  skipped?: boolean
}

const PRE_EXEC_CONFIG_DIR_GUARD_SCRIPT = [
  'if [ ! -d "$1" ]; then',
  '  printf "%s\\n" "$2"',
  '  exit 0',
  'fi',
  'shift 2',
  'exec "$@"'
].join('\n')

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
  // Await inside the bounded probe slot so a stalled 9P share cannot accumulate unbounded in-flight fs ops.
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
  const resolveDefault = deps.resolveDefaultDistro ?? resolveWslDefaultDistro
  const resolvedDistro = options.distro?.trim() || (await resolveDefault())
  if (!resolvedDistro || resolvedDistro === UNRESOLVED_WSL_DEFAULT) {
    return { code: null, stdout: '', stderr: '', timedOut: false, skipped: true }
  }
  const termination = (deps.createTermination ?? createWslProcessGroupTermination)(resolvedDistro)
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
    terminationBarrier: termination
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
