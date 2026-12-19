import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { hasOrcaClaudeChatEntrypoint } from '../../../shared/agent-launch/startup/claude-chat-entrypoint'
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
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

// A stalled filesystem must not hold up shutdown either. Never take or remove Claude's lock.
export async function waitForClaudeRefresh(lock: string): Promise<void> {
  const stop = new AbortController()
  const released = async (): Promise<void> => {
    while (!stop.signal.aborted) {
      const { mtimeMs } = await stat(lock)
      if (Date.now() - mtimeMs > CLAUDE_REFRESH_STALE_MS) {
        return
      }
      await delay(CLAUDE_REFRESH_POLL_MS, undefined, { signal: stop.signal })
    }
  }
  await withTimeout(released(), CLAUDE_REFRESH_WAIT_MS, undefined)
  stop.abort()
}
