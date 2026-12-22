// A Claude terminal Orca starts for a bot runs on the bot's own account, like the bot's chats.
import {
  getClaudeProfileRouter,
  withClaudeProfileTerminalEnv
} from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { resetClaudeConfigDirEnv } from '../../../claude/structured/launch/claude-config-dir-pin'
import type { ClaudeAccountSelectionTarget } from '../../../claude-accounts/selection/runtime-selection'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { CLAUDE_PROFILE_POINTER_ENV } from '../../../../shared/agent-accounts/claude/claude-profile-routing'

/** The bot's own Claude account for a Claude launch in its home or a worktree under it; null
 *  follows this computer's selection. */
export function botClaudeTerminalAccountId(
  runtime: Pick<OrcaRuntimeService, 'botSessionAccountId'> | undefined,
  target: ClaudeAccountSelectionTarget,
  worktreeId: string | undefined
): string | null {
  // A WSL terminal keeps its distro's selection, as a WSL chat does.
  if (!runtime || target.runtime === 'wsl') {
    return null
  }
  return runtime.botSessionAccountId('claude', worktreeId)
}

/** Without the selection pointer: the shell's `claude` function would follow it to this
 *  computer's account instead of the bot's. */
export function claudeTerminalEnv<Env extends Record<string, string> | undefined>(
  env: Env,
  target: ClaudeAccountSelectionTarget,
  botAccountId: string | null
): Env | Record<string, string> {
  if (!botAccountId) {
    return withClaudeProfileTerminalEnv(env, target)
  }
  const { [CLAUDE_PROFILE_POINTER_ENV]: _pointer, ...rest } = env ?? {}
  const router = getClaudeProfileRouter()
  if (router) {
    // As a bot chat: an account whose login is in the default folder runs there, whatever folder
    // the env names; the launch's own patch replaces this when the account has its own folder.
    resetClaudeConfigDirEnv(rest, router.userConfigDir(true))
  }
  return rest
}
