import { claudeCapacityAccountId } from '../../claude/structured/launch/claude-capacity-account-pin'
import type { CommitMessageAgentEnvironmentResolvers } from '../../text-generation/execution/commit-message-agent-environment'
import type { RuntimeAccountController } from '../../runtime/agent-session/environment/runtime-account-controller'
import { capacityRoutingEnabled, type CapacityRoutingSettings } from './capacity-account-routing'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { CLAUDE_NON_SUBSCRIPTION_ENV } from '../../claude/structured/lifecycle/claude-structured-acquisition-message'
import {
  CLAUDE_PROFILE_POINTER_ENV,
  CLAUDE_INJECTED_CONFIG_DIR_ENV
} from '../../../shared/agent-accounts/claude/claude-profile-routing'

/** Short title/commit-message requests use the same admission policy as chat launches. */
export function capacityGenerationEnvironment(
  original: CommitMessageAgentEnvironmentResolvers | undefined,
  settings: () => CapacityRoutingSettings,
  resolve: RuntimeAccountController['resolveCapacityAccount']
): CommitMessageAgentEnvironmentResolvers | undefined {
  if (!settings().accountCapacityRouting) {
    return original
  }
  return {
    ...original,
    prepareForCodexLaunch: async (target) => {
      if (!capacityRoutingEnabled(settings(), 'codex')) {
        return original?.prepareForCodexLaunch?.(target) ?? null
      }
      if (target?.runtime === 'wsl') {
        throw new Error('Capacity routing is unavailable for WSL generation.')
      }
      return (await resolve({ settings, provider: 'codex', prepare: true }))?.path ?? null
    },
    prepareForClaudeLaunch: async (target) => {
      if (!capacityRoutingEnabled(settings(), 'claude')) {
        if (!original?.prepareForClaudeLaunch) {
          throw new Error('Claude account preparation is unavailable.')
        }
        return original.prepareForClaudeLaunch(target)
      }
      if (target?.runtime === 'wsl') {
        throw new Error('Capacity routing is unavailable for WSL generation.')
      }
      const inherited = (await original?.resolveBaseEnvironment?.()) ?? process.env
      if (CLAUDE_NON_SUBSCRIPTION_ENV.some((key) => inherited[key]?.trim())) {
        throw new Error('Capacity routing cannot use a Claude authentication or billing override.')
      }
      const home = await resolve({ settings, provider: 'claude', prepare: true })
      const router = getClaudeProfileRouter()
      if (!home || !router) {
        throw new Error('Claude capacity account preparation is unavailable.')
      }
      const system = home.path === router.systemDefaultHome()
      return {
        configDir: home.path,
        provenance: system ? 'system' : `profile:${claudeCapacityAccountId(router, home.path)}`,
        envPatch: {
          CLAUDE_CONFIG_DIR: system ? router.userConfigDir() : home.path,
          [CLAUDE_PROFILE_POINTER_ENV]: undefined,
          [CLAUDE_INJECTED_CONFIG_DIR_ENV]: undefined
        }
      }
    }
  }
}
