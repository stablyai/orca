import { lstat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { hasOrcaClaudeChatEntrypoint } from '../../../shared/agent-launch/startup/claude-chat-entrypoint'
import { readEnvironmentVariable } from '../../../shared/shell/launch/environment-overlay'

export const CLAUDE_REFRESH_STALE_MS = 60_000
export const CLAUDE_REFRESH_WAIT_MS = 1_000
export const CLAUDE_REFRESH_POLL_MS = 100

function claudeRefreshLockPath(env: NodeJS.ProcessEnv, cwd: string): string {
  const config = readEnvironmentVariable(env, 'CLAUDE_CONFIG_DIR')
  const home = readEnvironmentVariable(env, process.platform === 'win32' ? 'USERPROFILE' : 'HOME')
  return resolve(cwd, config || join(home || homedir(), '.claude'), '.oauth_refresh.lock')
}

export function refreshLockForLaunch(
  command: string,
  env: NodeJS.ProcessEnv,
  cwd: string,
  agentId?: string
): { claudeRefreshLock?: string } {
  const claude =
    agentId !== undefined
      ? agentId === 'claude'
      : hasOrcaClaudeChatEntrypoint(env) || /(?:^|[\\/])claude(?:\.exe|\.cmd)?$/i.test(command)
  return claude ? { claudeRefreshLock: claudeRefreshLockPath(env, cwd) } : {}
}

export type RefreshProbe = (signal: AbortSignal) => Promise<void>

async function pollLock(path: string, signal: AbortSignal, deadline: number): Promise<void> {
  while (!signal.aborted && performance.now() < deadline) {
    const lock = await lstat(path)
    if (
      signal.aborted ||
      performance.now() >= deadline ||
      lock.isSymbolicLink() ||
      Date.now() - lock.mtimeMs > CLAUDE_REFRESH_STALE_MS
    ) {
      return
    }
    await new Promise<void>((resolve) => {
      const wake = (): void => {
        clearTimeout(timer)
        signal.removeEventListener('abort', wake)
        resolve()
      }
      const timer = setTimeout(wake, CLAUDE_REFRESH_POLL_MS)
      signal.addEventListener('abort', wake, { once: true })
    })
  }
}

// Share one allowance across stdin, TERM and forced reap, excluding time spent in normal grace.
export class ClaudeRefreshWait {
  private remaining = CLAUDE_REFRESH_WAIT_MS
  private pending?: Promise<void>
  private readonly stop = new AbortController()

  constructor(private readonly lock: string | RefreshProbe) {}

  readonly cancel = (): void => this.stop.abort()

  wait(): Promise<void> {
    return (this.pending ??= this.check().finally(() => {
      this.pending = undefined
    }))
  }

  private async check(): Promise<void> {
    const { signal } = this.stop
    if (signal.aborted || this.remaining <= 0) {
      return
    }
    const start = performance.now()
    const deadline = setTimeout(this.cancel, this.remaining)
    const aborted = Promise.withResolvers<void>()
    const onAbort = (): void => aborted.resolve()
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      const released =
        typeof this.lock === 'string'
          ? pollLock(this.lock, signal, start + this.remaining)
          : this.lock(signal)
      await Promise.race([released, aborted.promise])
    } catch {
      // Missing, inaccessible or unsupported locks cannot block shutdown.
    } finally {
      clearTimeout(deadline)
      signal.removeEventListener('abort', onAbort)
      this.remaining -= performance.now() - start
    }
  }
}
