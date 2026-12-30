import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV,
  CLAUDE_USER_CONFIG_DIR_ENV
} from '#shared/agent-accounts/claude/claude-profile-routing'
import {
  overlayLaunchEnvironment,
  readEnvironmentVariable
} from '#shared/shell/launch/environment-overlay'
import { withClaudeProfileTerminalEnv } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { mergePtyEnvDeletions } from '../../../pty/host-env/pi-agent'
import type { PtyIpcSpawnState } from '../ipc/spawn-state'
import type { RuntimePtySpawnState } from '../runtime/spawn-state'

export async function preparePtyClaudeAccount(
  ctx: PtyIpcSpawnState | RuntimePtySpawnState
): Promise<void> {
  const { args, codexSelectionTarget: target } = ctx
  // Only the agent's own settings establish intent. The pane env may carry a previous account.
  const agentEnv = args.launchConfig?.agentEnv
  const dir = agentEnv && readEnvironmentVariable(agentEnv, 'CLAUDE_CONFIG_DIR')
  if (typeof dir === 'string' && dir.trim()) {
    const launch = overlayLaunchEnvironment(
      { env: args.env ?? {}, envToDelete: args.envToDelete ?? [] },
      process.platform,
      { CLAUDE_CONFIG_DIR: dir }
    )
    args.env = launch.env
    // A persistent daemon can otherwise pass the shell function an old account pointer.
    args.envToDelete = mergePtyEnvDeletions(launch.envToDelete, [
      CLAUDE_PROFILE_POINTER_ENV,
      CLAUDE_INJECTED_CONFIG_DIR_ENV,
      CLAUDE_USER_CONFIG_DIR_ENV
    ])
    ctx.claudeAuth = null
    return
  }
  args.env = withClaudeProfileTerminalEnv(args.env, target)
  ctx.claudeAuth =
    ctx.isClaudeLaunch && ctx.deps.prepareClaudeAuth
      ? await ctx.deps.prepareClaudeAuth(target)
      : null
}
