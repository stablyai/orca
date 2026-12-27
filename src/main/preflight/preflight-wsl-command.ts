import { buildPosixFallbackPathPrelude } from '../../shared/shell/command-resolution/posix-version-manager-bin-dirs'
import { runWslProcess, type WslResult } from '../wsl/execution/wsl-runner'
import { mayStartPreflightWsl } from './preflight-wsl-stop-check'
import type { WslPreflightTarget } from './preflight-wsl-agent-detection'

export type PreflightWslCommandResult = { stdout: string; stderr: string }

export function runPreflightScriptInWsl(
  target: WslPreflightTarget,
  script: string,
  timeoutMs: number,
  options: { cwd?: string; maxOutputBytes?: number } = {}
): Promise<WslResult> {
  // Use cached login PATH without shell startup banners.
  return runWslProcess({
    distro: target.distro,
    loginPath: 'preferred',
    script,
    shell: 'sh',
    timeoutMs,
    canStart: () => mayStartPreflightWsl(target),
    ...(options.cwd ? { cwd: options.cwd } : {}),
    ...(options.maxOutputBytes ? { maxOutputBytes: options.maxOutputBytes } : {})
  })
}

export async function runPreflightCommandInWsl(
  target: WslPreflightTarget,
  command: string,
  timeoutMs: number
): Promise<PreflightWslCommandResult> {
  // Append version-manager fallback directories while keeping resolved login PATH authoritative (#9725).
  const result = await runPreflightScriptInWsl(
    target,
    `${buildPosixFallbackPathPrelude()}\n${command}`,
    timeoutMs
  )
  // Match execFile rejection semantics so callers retain captured output for auth-success fallback.
  if (result.timedOut || result.code !== 0) {
    throw Object.assign(new Error(`WSL command failed: ${command}`), {
      code: result.code,
      stdout: result.stdout,
      stderr: result.stderr,
      timedOut: result.timedOut
    })
  }
  return { stdout: result.stdout, stderr: result.stderr }
}
