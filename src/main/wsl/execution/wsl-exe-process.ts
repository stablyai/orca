import { runProcess } from '@orca/process-host'
import type { ProcessResult, ProcessSpec } from '@orca/process-host/process-spec'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import { withTimeoutResult } from '#shared/concurrency/promise-timeout-fallback'
import {
  resolveWslInteropSpawnCwd,
  resolveWslInteropSpawnCwdAsync
} from './wsl-interop-spawn-directory'

export const WSL_PROBE_TIMEOUT_MS = 5000

type WslProbe = ProcessSpec & { timeoutMs: number }
type WslListResult = ProcessResult & { sinceStartMs?: number }
type WslListRunner = (probe: WslProbe, startAllowanceMs?: number) => Promise<WslListResult>

/** A list takes about 0.3 s; one that took this long may have waited while its distro stopped. */
const LATE_ANSWER_MS = 1_000

let runList: WslListRunner | undefined

/** Windows Electron main starts lists off its own thread; other processes start them where they are. */
export function setWslListRunner(runner: WslListRunner): void {
  runList = runner
}

/** Only for `--list`: any `-d` call starts its distro, so a late or repeated one could undo the user's stop. */
export async function runWslListProbe(
  probe: WslProbe,
  startAllowanceMs?: number,
  onStart?: (at: number) => void
): Promise<ProcessResult> {
  const result = await askWslList(probe, startAllowanceMs, onStart)
  const isLate = startAllowanceMs !== undefined && (result.sinceStartMs ?? 0) > LATE_ANSWER_MS
  // The second answer counts even when late: where wsl.exe is always slow, none would.
  return isLate ? askWslList(probe, startAllowanceMs, onStart) : result
}

async function askWslList(
  probe: WslProbe,
  startAllowanceMs?: number,
  onStart?: (at: number) => void
): Promise<WslListResult> {
  const askedAt = performance.now()
  onStart?.(askedAt)
  const result = await (runList ? runList(probe, startAllowanceMs) : runProcess(probe))
  const maxAgeMs = startAllowanceMs === undefined ? Infinity : startAllowanceMs + probe.timeoutMs
  // Exit 0 can come after the deadline, or before a blocked thread's timer notices it: too old to trust.
  if (result.timedOut || performance.now() - askedAt > maxAgeMs) {
    throw new Error('wsl.exe timed out')
  }
  return result
}

export async function runWslExe(
  args: string[],
  env?: NodeJS.ProcessEnv,
  timeoutMs = WSL_PROBE_TIMEOUT_MS,
  run: (probe: WslProbe) => Promise<ProcessResult> = (probe) => runProcess(probe)
): Promise<string> {
  const cwd = await withTimeoutResult(resolveWslInteropSpawnCwdAsync(), timeoutMs)
  if (!cwd.ok) {
    throw new Error('wsl.exe start folder lookup timed out')
  }
  return wslExeStdout(
    await run({
      ...wslExeSpecIn(cwd.value, args, timeoutMs, env),
      timeoutMs,
      captureStdoutAsBytes: true
    })
  )
}

export function wslExeProcessSpec(
  args: readonly string[],
  timeoutMs: number,
  env?: NodeJS.ProcessEnv
): ProcessSpec {
  return wslExeSpecIn(resolveWslInteropSpawnCwd(), args, timeoutMs, env)
}

function wslExeSpecIn(
  cwd: string | undefined,
  args: readonly string[],
  timeoutMs: number,
  env?: NodeJS.ProcessEnv
): ProcessSpec {
  // Deleted inherited worktree cwd also produces ENOENT, which must not mean WSL is absent.
  return {
    program: windowsSystem32Binary('wsl.exe'),
    args,
    env,
    timeoutMs,
    cwd
  }
}

export function wslExeFailure(result: ProcessResult): string | null {
  if (result.code === 0) {
    return null
  }
  return result.timedOut
    ? 'wsl.exe timed out'
    : `wsl.exe exited with ${result.code ?? result.signal}`
}

/** wsl.exe writes its lists as UTF-16LE even with WSL_UTF8 set; as UTF-8 they keep NUL bytes and lose names outside ASCII. */
export function decodeWslExeOutput(bytes: Buffer): string {
  return bytes.includes(0) ? bytes.toString('utf16le') : bytes.toString('utf8')
}

export function wslExeStdout(result: ProcessResult): string {
  const failure = wslExeFailure(result)
  if (failure) {
    throw new Error(failure)
  }
  return result.stdoutBytes ? decodeWslExeOutput(result.stdoutBytes) : result.stdout
}
