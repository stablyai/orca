import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  requireLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { resolveTuiAgentLaunchEnv } from '../../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import { expandHomeEnv } from '#shared/shell/command-resolution/node-cli-command-resolution'
import {
  overlayEnvironmentVariables,
  readEnvironmentVariable
} from '../../../../shared/shell/launch/environment-overlay'
import { acpLaunchSpecFor } from '../../../agent-acp/acp-launch-registry'
import { getClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import {
  claudeConfigDirEnvPatch,
  withoutInheritedClaudeConfigDir
} from '../../../claude/structured/launch/claude-config-dir-pin'
import { resolveClaudeStructuredLaunchHome } from '../../../claude/structured/launch/claude-structured-launch-home'
import { claudeUsesHostCredentials } from '../../../claude/structured/launch/claude-structured-acquisition-launch'
import { codexUsesHostCredentials } from '../../../codex/structured/launch/codex-configured-launch-defaults'
import type { LocalGenerationTarget } from '../../../text-generation/source-control-text-generation-types'

/** Default naming follows the native account binding; explicit recipes retain CLI routing.
 *  Null when another credential would take the prompt instead of `chosenHome`'s account. */
export async function chatNamingAgentTarget(
  record: AgentSessionRecord,
  cwd: string,
  resolveEnvironment: (agent: string) => Promise<Record<string, string>>,
  settings: Parameters<typeof resolveTuiAgentLaunchEnv>[1],
  /** The home of the account chosen for the chat's bot. */
  chosenHome?: AgentSessionAccountHome
): Promise<LocalGenerationTarget | null> {
  const accountHome = chosenHome ?? record.accountHome
  let env = await resolveEnvironment(record.provider)
  const spec = acpLaunchSpecFor(record.provider)
  if (spec) {
    env = spec.account.environment(accountHome, env)
    const launchEnv = resolveTuiAgentLaunchEnv(record.provider, settings)
    const deleted = spec.scrubEnvironment?.(env, process.env, undefined, launchEnv) ?? []
    const targetEnv: NodeJS.ProcessEnv = { ...env }
    for (const key of deleted) {
      targetEnv[key] = undefined
    }
    return { kind: 'local', cwd, env: targetEnv }
  }
  const home = requireLegacyAgentSessionAccountHome(accountHome)
  if (record.provider === 'claude') {
    env = overlayEnvironmentVariables(
      withoutInheritedClaudeConfigDir(env),
      expandHomeEnv(resolveTuiAgentLaunchEnv('claude', settings)),
      process.platform
    )
    const path = chosenHome
      ? home.path
      : await resolveClaudeStructuredLaunchHome(getClaudeProfileRouter(), env, home.path)
    const patch = claudeConfigDirEnvPatch(path, { env })
    if (chosenHome && !(await claudeUsesHostCredentials(path, { ...env, ...patch }))) {
      return null
    }
    return { kind: 'local', cwd, env: { CLAUDE_CONFIG_DIR: undefined, ...env, ...patch } }
  }
  if (
    chosenHome &&
    record.provider === 'codex' &&
    // Only `codex exec`, which names chats, takes this key over the saved login.
    (readEnvironmentVariable(env, 'CODEX_API_KEY')?.trim() ||
      !(await codexUsesHostCredentials(home.path, env)))
  ) {
    return null
  }
  return { kind: 'local', cwd, env: { ...env, [home.variable]: home.path } }
}
