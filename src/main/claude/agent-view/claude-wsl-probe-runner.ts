import { randomUUID } from 'node:crypto'
import { access } from 'node:fs/promises'
import { runProcess } from '@orca/process-host'
import { toWindowsWslPath } from '../../../shared/file-access/wsl-paths'
import {
  resolveWslDefaultDistro,
  UNRESOLVED_WSL_DEFAULT
} from '../../wsl/discovery/wsl-default-distro'
import { runWslProcess, type WslResult } from '../../wsl/execution/wsl-runner'

const GUEST_FOLDER_ACCESS_TIMEOUT_MS = 2_000
export const DEFAULT_WSL_PROBE_GRACE_MS = 2_000
const HOST_BARRIER_MARGIN_MS = 6_000

/**
 * POSIX guest supervisor for bounded sideload probes:
 * 1. Re-checks optional `$config_dir` right before exec so removed guest profiles are never recreated.
 * 2. Runs the probe in its own process group (`setsid`, falling back to job-control `set -m`).
 * 3. On timeout or signal, sends TERM -> grace -> KILL to `-$pgid`, reaps `$pgid`, and polls `kill -0 -$pgid`
 *    until the entire group is confirmed gone before exiting (and before the host releases active slot credit).
 */
export const WSL_SIDELOAD_PROBE_SUPERVISOR_SCRIPT = [
  'set -u',
  'timeout_sec=$1',
  'grace_sec=$2',
  'timeout_marker=$3',
  'skip_marker=$4',
  'config_dir=$5',
  'shift 5',
  'if [ -n "$config_dir" ] && [ ! -d "$config_dir" ]; then',
  '  printf "%s\\n" "$skip_marker"',
  '  exit 0',
  'fi',
  'sup=$$',
  'timed_out=0',
  'interrupted=0',
  'trap "timed_out=1" USR1',
  'trap "interrupted=1" TERM HUP INT',
  'if command -v setsid >/dev/null 2>&1; then',
  '  setsid "$@" </dev/null &',
  '  pgid=$!',
  'else',
  '  set -m 2>/dev/null || true',
  '  "$@" </dev/null &',
  '  pgid=$!',
  'fi',
  '(',
  '  sleep "$timeout_sec" </dev/null >/dev/null 2>&1 &',
  '  sp=$!',
  '  trap \'kill "$sp" 2>/dev/null; exit 0\' TERM HUP INT',
  '  wait "$sp" 2>/dev/null',
  '  kill -USR1 "$sup" 2>/dev/null',
  ') </dev/null >/dev/null 2>&1 &',
  'watcher=$!',
  'wait "$pgid" 2>/dev/null',
  'status=$?',
  'kill -TERM "$watcher" 2>/dev/null || true',
  'wait "$watcher" 2>/dev/null || true',
  'terminate_group() {',
  '  kill -TERM -"$pgid" 2>/dev/null || kill -TERM "$pgid" 2>/dev/null || true',
  '  grace_expired=0',
  '  trap "grace_expired=1" USR2',
  '  (',
  '    sleep "$grace_sec" </dev/null >/dev/null 2>&1 &',
  '    gp=$!',
  '    trap \'kill "$gp" 2>/dev/null; exit 0\' TERM HUP INT',
  '    wait "$gp" 2>/dev/null',
  '    kill -USR2 "$sup" 2>/dev/null',
  '  ) </dev/null >/dev/null 2>&1 &',
  '  grace_watcher=$!',
  '  wait "$pgid" 2>/dev/null || true',
  '  kill -TERM "$grace_watcher" 2>/dev/null || true',
  '  wait "$grace_watcher" 2>/dev/null || true',
  '  if [ "$grace_expired" -eq 1 ] || kill -0 -"$pgid" 2>/dev/null; then',
  '    kill -KILL -"$pgid" 2>/dev/null || kill -KILL "$pgid" 2>/dev/null || true',
  '    wait "$pgid" 2>/dev/null || true',
  '    ticks=0',
  '    while [ "$ticks" -lt 50 ]; do',
  '      kill -0 -"$pgid" 2>/dev/null || break',
  '      sleep 0.1',
  '      ticks=$((ticks + 1))',
  '    done',
  '  fi',
  '}',
  'if [ "$timed_out" -eq 1 ] || [ "$interrupted" -eq 1 ] || kill -0 -"$pgid" 2>/dev/null; then',
  '  terminate_group',
  'fi',
  'if [ "$timed_out" -eq 1 ]; then',
  '  printf "%s\\n" "$timeout_marker"',
  '  exit 124',
  'fi',
  'if [ "$interrupted" -eq 1 ]; then',
  '  exit 143',
  'fi',
  'exit "$status"'
].join('\n')

function formatSeconds(ms: number): string {
  const seconds = Math.max(0.05, ms / 1000)
  return Number.isInteger(seconds) ? String(seconds) : seconds.toFixed(3).replace(/0+$/, '')
}

export type WslSideloadProbeResult = {
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
  skipped?: boolean
}

export function interpretSupervisedProbeResult(
  result: Pick<WslResult, 'code' | 'stdout' | 'stderr' | 'timedOut'>,
  markers: { timeoutMarker: string; skipMarker: string }
): WslSideloadProbeResult {
  if (result.stdout.includes(markers.skipMarker)) {
    return { code: null, stdout: '', stderr: '', timedOut: false, skipped: true }
  }
  const timedOut =
    result.timedOut || result.stdout.includes(markers.timeoutMarker) || result.code === 124
  const stdout = result.stdout.includes(markers.timeoutMarker)
    ? result.stdout.split(markers.timeoutMarker).join('').trimEnd()
    : result.stdout
  return {
    code: timedOut ? null : result.code,
    stdout,
    stderr: result.stderr,
    timedOut
  }
}

export function buildWslSideloadProbeArgs(options: {
  timeoutMs: number
  graceMs?: number
  timeoutMarker: string
  skipMarker: string
  configDirToCheck?: string
  program: string
  args: readonly string[]
}): string[] {
  return [
    formatSeconds(options.timeoutMs),
    formatSeconds(options.graceMs ?? DEFAULT_WSL_PROBE_GRACE_MS),
    options.timeoutMarker,
    options.skipMarker,
    options.configDirToCheck ?? '',
    options.program,
    ...options.args
  ]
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
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      access(toWindowsWslPath(guestPath, resolved)).then(
        () => true,
        () => false
      ),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), GUEST_FOLDER_ACCESS_TIMEOUT_MS)
        timer.unref?.()
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}

/** Run a WSL sideload probe under the guest process-group supervisor so timeouts confirm group death before settling. */
export async function runWslSideloadProbe(
  options: {
    distro?: string
    cwd: string
    program: string
    args: readonly string[]
    env: Record<string, string>
    timeoutMs: number
    graceMs?: number
    maxOutputBytes: number
    configDirToCheck?: string
  },
  runner: typeof runWslProcess = runWslProcess
): Promise<WslSideloadProbeResult> {
  const nonce = randomUUID().replaceAll('-', '')
  const timeoutMarker = `__ORCA_WSL_PROBE_TIMEOUT_${nonce}__`
  const skipMarker = `__ORCA_WSL_PROBE_SKIPPED_${nonce}__`
  const graceMs = options.graceMs ?? DEFAULT_WSL_PROBE_GRACE_MS
  const result = await runner({
    distro: options.distro,
    loginPath: 'preferred',
    cwd: options.cwd,
    script: WSL_SIDELOAD_PROBE_SUPERVISOR_SCRIPT,
    shell: 'sh',
    args: buildWslSideloadProbeArgs({
      timeoutMs: options.timeoutMs,
      graceMs,
      timeoutMarker,
      skipMarker,
      configDirToCheck: options.configDirToCheck,
      program: options.program,
      args: options.args
    }),
    env: options.env,
    // Keep the host deadline strictly above guest timeout + grace so the guest finishes group termination first.
    timeoutMs: options.timeoutMs + graceMs + HOST_BARRIER_MARGIN_MS,
    maxOutputBytes: options.maxOutputBytes,
    terminationBarrier: true
  })
  return interpretSupervisedProbeResult(result, { timeoutMarker, skipMarker })
}

/** Run the exact guest supervisor script locally via `/bin/sh` for cross-platform lifecycle verification. */
export async function runSupervisedPosixProbe(options: {
  cwd: string
  program: string
  args: readonly string[]
  env?: Record<string, string>
  timeoutMs: number
  graceMs?: number
  maxOutputBytes?: number
  configDirToCheck?: string
}): Promise<WslSideloadProbeResult> {
  const nonce = randomUUID().replaceAll('-', '')
  const timeoutMarker = `__ORCA_WSL_PROBE_TIMEOUT_${nonce}__`
  const skipMarker = `__ORCA_WSL_PROBE_SKIPPED_${nonce}__`
  const graceMs = options.graceMs ?? DEFAULT_WSL_PROBE_GRACE_MS
  const result = await runProcess({
    program: '/bin/sh',
    args: [
      '-c',
      WSL_SIDELOAD_PROBE_SUPERVISOR_SCRIPT,
      '--',
      ...buildWslSideloadProbeArgs({
        timeoutMs: options.timeoutMs,
        graceMs,
        timeoutMarker,
        skipMarker,
        configDirToCheck: options.configDirToCheck,
        program: options.program,
        args: options.args
      })
    ],
    cwd: options.cwd,
    env: options.env,
    input: '',
    timeoutMs: options.timeoutMs + graceMs + HOST_BARRIER_MARGIN_MS,
    maxOutputBytes: options.maxOutputBytes ?? 8192,
    terminationBarrier: true
  })
  return interpretSupervisedProbeResult(result, { timeoutMarker, skipMarker })
}
