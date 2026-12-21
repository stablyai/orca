import { homedir } from 'node:os'
import { posix, resolve, win32 } from 'node:path'
import { hasOrcaClaudeChatEntrypoint } from '../../../shared/agent-launch/startup/claude-chat-entrypoint'
import { readEnvironmentVariable } from '../../../shared/shell/launch/environment-overlay'

export const CLAUDE_REFRESH_WAIT_MS = 1_000
const CLAUDE_BASENAME = /(?:^|[\\/])claude(?:\.exe|\.cmd)?$/i

export function claudeRefreshLockPath(
  env: Readonly<Record<string, string | undefined>>,
  cwd: string,
  platform: NodeJS.Platform = process.platform
): string {
  const win = platform === 'win32'
  const read = (key: string) => readEnvironmentVariable(env, key, platform)
  const home = read(win ? 'USERPROFILE' : 'HOME') || (win ? read('HOME') : undefined)
  const api = win ? win32 : posix
  const base = read('CLAUDE_CONFIG_DIR') || api.join(home || homedir(), '.claude')
  const fn = !win && process.platform !== 'win32' ? resolve : api.resolve
  return fn(cwd, base, '.oauth_refresh.lock')
}

export function refreshLockForLaunch(
  command: string,
  env: Readonly<Record<string, string | undefined>>,
  cwd: string,
  agentId?: string,
  platform: NodeJS.Platform = process.platform
): { claudeRefreshLock?: string } {
  const ok =
    agentId !== undefined
      ? agentId === 'claude'
      : hasOrcaClaudeChatEntrypoint(env, platform) || CLAUDE_BASENAME.test(command)
  return ok ? { claudeRefreshLock: claudeRefreshLockPath(env, cwd, platform) } : {}
}

export function providerExecProtocolArgs(
  launch: { command: string; args: readonly string[] },
  o: Record<'stdinEndGraceMs' | 'sigtermGraceMs', number> &
    Record<'lifetime' | 'closeRequest', string> & { claudeRefreshLock?: string }
): string[] {
  const lock = o.claudeRefreshLock
  const flag = lock ? '--cli-input-fd7-refresh-v2' : '--cli-input-fd7'
  const head = [flag, `${o.stdinEndGraceMs}`, `${o.sigtermGraceMs}`, o.lifetime, o.closeRequest]
  return [...head, ...(lock ? [lock] : []), '--', launch.command, ...launch.args]
}
