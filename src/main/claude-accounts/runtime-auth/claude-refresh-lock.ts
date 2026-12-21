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
  const config = readEnvironmentVariable(env, 'CLAUDE_CONFIG_DIR', platform)
  const home =
    readEnvironmentVariable(env, platform === 'win32' ? 'USERPROFILE' : 'HOME', platform) ||
    (platform === 'win32' ? readEnvironmentVariable(env, 'HOME', platform) : undefined)
  const api = platform === 'win32' ? win32 : posix
  const base = config || api.join(home || homedir(), '.claude')
  return (platform !== 'win32' && process.platform !== 'win32' ? resolve : api.resolve)(
    cwd,
    base,
    '.oauth_refresh.lock'
  )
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
  return [
    lock ? '--cli-input-fd7-refresh-v2' : '--cli-input-fd7',
    `${o.stdinEndGraceMs}`,
    `${o.sigtermGraceMs}`,
    o.lifetime,
    o.closeRequest,
    ...(lock ? [lock] : []),
    '--',
    launch.command,
    ...launch.args
  ]
}
