import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { requireLegacyAgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { resolveTuiAgentLaunchEnv } from '../../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import { overlayEnvironmentVariables } from '../../../../shared/shell/launch/environment-overlay'
import { acpLaunchSpecFor } from '../../../acp/launch/acp-launch-registry'
import { getClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import {
  claudeConfigDirEnvPatch,
  withoutInheritedClaudeConfigDir
} from '../../../claude/structured/launch/claude-config-dir-pin'
import { hasExplicitClaudeOAuthToken } from '../../../claude/structured/launch/claude-launch-account'
import { resolveClaudeStructuredLaunchHome } from '../../../claude/structured/launch/claude-structured-launch-home'
import type { CommitMessageGenerationTarget } from '../../../text-generation/source-control-text-generation-types'

/** Default naming follows the native account binding; explicit recipes retain CLI routing. */
export async function chatNamingAgentTarget(
  record: AgentSessionRecord,
  cwd: string,
  resolveEnvironment: (agent: string) => Promise<Record<string, string>>,
  settings: Parameters<typeof resolveTuiAgentLaunchEnv>[1]
): Promise<CommitMessageGenerationTarget> {
  let env = await resolveEnvironment(record.provider)
  const spec = acpLaunchSpecFor(record.provider)
  if (spec) {
    env = spec.account.environment(record.accountHome, env)
    const deleted = spec.scrubEnvironment?.(env, process.env) ?? []
    const targetEnv: NodeJS.ProcessEnv = { ...env }
    for (const key of deleted) {
      targetEnv[key] = undefined
    }
    return { kind: 'local', cwd, env: targetEnv }
  }
  const home = requireLegacyAgentSessionAccountHome(record.accountHome)
  if (record.provider === 'claude') {
    const overlay = resolveTuiAgentLaunchEnv('claude', settings)
    env = overlayEnvironmentVariables(
      withoutInheritedClaudeConfigDir(env),
      overlay,
      process.platform
    )
    const path = await resolveClaudeStructuredLaunchHome(getClaudeProfileRouter(), env, home.path, {
      overlay
    })
    const patch = claudeConfigDirEnvPatch(path, { env })
    const keepOAuth = hasExplicitClaudeOAuthToken(env, process.platform)
    return {
      kind: 'local',
      cwd,
      env: {
        CLAUDE_CONFIG_DIR: undefined,
        ...(keepOAuth ? {} : { CLAUDE_CODE_OAUTH_TOKEN: undefined }),
        ...env,
        ...patch
      }
    }
  }
  return { kind: 'local', cwd, env: { ...env, [home.variable]: home.path } }
}
