import { runProcess } from '@orca/process-host'
import type { ProcessResult, ProcessSpec } from '@orca/process-host/process-spec'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import { withTimeoutResult } from '#shared/concurrency/promise-timeout-fallback'
import {
  resolveWslInteropSpawnCwd,
  resolveWslInteropSpawnCwdAsync
} from './wsl-interop-spawn-directory'

export const WSL_PROBE_TIMEOUT_MS = 5000

export async function runWslExe(
  args: string[],
  env?: NodeJS.ProcessEnv,
  timeoutMs = WSL_PROBE_TIMEOUT_MS
): Promise<string> {
  const cwd = await withTimeoutResult(resolveWslInteropSpawnCwdAsync(), timeoutMs)
  if (!cwd.ok) {
    throw new Error('wsl.exe start folder lookup timed out')
  }
  return wslExeStdout(
    await runProcess({
      ...wslExeSpecIn(cwd.value, args, timeoutMs, env),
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
