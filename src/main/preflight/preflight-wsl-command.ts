import { buildPosixFallbackPathPrelude } from '../../shared/shell/command-resolution/posix-version-manager-bin-dirs'
import { runWslProcess } from '../wsl/execution/wsl-runner'
import type { WslPreflightTarget } from './preflight-wsl-agent-detection'

export type PreflightWslCommandResult = { stdout: string; stderr: string }

export async function runPreflightCommandInWsl(
  target: WslPreflightTarget,
  command: string,
  timeoutMs: number,
  options?: { maxOutputBytes?: number }
): Promise<PreflightWslCommandResult> {
  // Use cached login PATH without shell startup banners.
  const result = await runWslProcess({
    distro: target.distro,
    loginPath: 'preferred',
    // Append version-manager fallback directories while keeping resolved login PATH authoritative (#9725).
    script: `${buildPosixFallbackPathPrelude()}\n${command}`,
    timeoutMs,
    maxOutputBytes: options?.maxOutputBytes
  })
  // Match execFile rejection semantics so callers retain captured output for auth-success fallback.
  if (result.timedOut || result.outputTruncated || result.code !== 0) {
    throw Object.assign(new Error(`WSL command failed: ${command}`), {
      code: result.code,
      stdout: result.stdout,
      stderr: result.stderr,
      timedOut: result.timedOut,
      outputTruncated: result.outputTruncated
    })
  }
  return { stdout: result.stdout, stderr: result.stderr }
}
