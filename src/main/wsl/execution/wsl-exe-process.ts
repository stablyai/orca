import { runProcess } from '@orca/process-host'
import type { ProcessResult, ProcessSpec } from '@orca/process-host/process-spec'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import { resolveWslInteropSpawnCwd } from './wsl-interop-spawn-directory'

export const WSL_PROBE_TIMEOUT_MS = 5000

type WslProbeRunner = (probe: ProcessSpec & { timeoutMs: number }) => Promise<ProcessResult>

let probeRunner: WslProbeRunner | undefined

/** Windows Electron main starts these probes off its own thread; standalone hosts and services run them where they are. */
export function setWslProbeRunner(runner: WslProbeRunner): void {
  probeRunner = runner
}

/** Only for commands that read: a lost worker makes the runner ask again. */
export async function runWslExe(
  args: string[],
  env?: NodeJS.ProcessEnv,
  timeoutMs = WSL_PROBE_TIMEOUT_MS
): Promise<string> {
  return wslExeStdout(
    await (probeRunner ?? runProcess)({
      ...wslExeProcessSpec(args, timeoutMs, env),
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
  // Deleted inherited worktree cwd also produces ENOENT, which must not mean WSL is absent.
  return {
    program: windowsSystem32Binary('wsl.exe'),
    args,
    env,
    timeoutMs,
    cwd: resolveWslInteropSpawnCwd()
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
