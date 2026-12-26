import { classifyDaemonBunAotFailure } from '../../bun-runtime/bun-aot-circuit-breaker'

/** Default readiness IPC budget; callers may allow longer. */
export const DAEMON_CHILD_STARTUP_TIMEOUT_MS = 10_000
/** It starts in about 0.1 s, and a terminal waits for Node behind it. */
const JIT_DAEMON_STARTUP_TIMEOUT_MS = 4_000
/** Extended Windows readiness budget; cold starts under antivirus can exceed 10 s. */
export const WINDOWS_DAEMON_STARTUP_TIMEOUT_MS = 30_000

export function resolveDaemonStartupTimeoutMs(
  startupTimeoutMs?: number,
  bunRole: 'daemon' | 'jit_daemon' | null = null
): number {
  if (process.platform === 'win32') {
    return startupTimeoutMs ?? WINDOWS_DAEMON_STARTUP_TIMEOUT_MS
  }
  const timeoutMs = startupTimeoutMs ?? DAEMON_CHILD_STARTUP_TIMEOUT_MS
  return bunRole === 'jit_daemon' ? Math.min(timeoutMs, JIT_DAEMON_STARTUP_TIMEOUT_MS) : timeoutMs
}

/** Node is next for the JIT daemon, so its launch must not wait for it a second time. */
export function isJitDaemonStartupTimeout(
  error: unknown,
  bunRole: 'daemon' | 'jit_daemon' | null
): boolean {
  return bunRole === 'jit_daemon' && classifyDaemonBunAotFailure(error).reason === 'startup_timeout'
}
