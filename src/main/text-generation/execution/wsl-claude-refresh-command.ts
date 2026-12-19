import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import {
  CLAUDE_REFRESH_WAIT_MS,
  CLAUDE_REFRESH_POLL_MS,
  CLAUDE_REFRESH_STALE_MS
} from '../../claude-accounts/runtime-auth/claude-refresh-lock'

// Use the guest login profile and cwd. Bound the guest loop even if its Windows launcher dies.
const WSL_REFRESH_WAIT = `
lock="\${CLAUDE_CONFIG_DIR:-$HOME/.claude}/.oauth_refresh.lock"
i=0
while [ "$i" -lt ${CLAUDE_REFRESH_WAIT_MS / CLAUDE_REFRESH_POLL_MS} ] && [ ! -L "$lock" ]; do
  modified=$(stat -c %Y -- "$lock") || break
  [ $(( $(date +%s) - modified )) -le ${CLAUDE_REFRESH_STALE_MS / 1000} ] || break
  sleep ${CLAUDE_REFRESH_POLL_MS / 1000}
  i=$((i+1))
done`

export function wslClaudeRefreshCommand(commandEntries: [string, string][]): string {
  const overrides = commandEntries
    .filter(([key]) => key === 'HOME' || key === 'CLAUDE_CONFIG_DIR')
    .map(([key, value]) => `command export ${key}=${quotePosixShell(value)}`)
  return [...overrides, `/bin/sh -c ${quotePosixShell(WSL_REFRESH_WAIT)}`].join(' && ')
}
