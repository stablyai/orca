import { CLAUDE_ACCOUNT_PIN_ENV } from '../../../../shared/agent-accounts/claude/claude-account-pin'
import type { SleepingAgentLaunchConfig } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { AgentPaneRestartSession } from './restart-agent-pane-types'

type RestartLaunch = { env?: Record<string, string>; launchConfig?: SleepingAgentLaunchConfig }

function layRestartEnv(
  env: Record<string, string> | undefined,
  session: AgentPaneRestartSession
): Record<string, string> | undefined {
  const dropsPin = session.useSelectedAccount === true && !!env && CLAUDE_ACCOUNT_PIN_ENV in env
  if (!session.extraLaunchEnv && !dropsPin) {
    return env
  }
  const next = { ...env, ...session.extraLaunchEnv }
  if (session.useSelectedAccount) {
    delete next[CLAUDE_ACCOUNT_PIN_ENV]
  }
  return next
}

/** The restart's launch with its extra env, which the recorded recipe keeps as well, so a later
 *  restart, sleep or restore of the replacement launches with it again. A restart onto the
 *  selected account drops a terminal's Claude account pin. */
export function withAgentPaneRestartEnv<T extends RestartLaunch>(
  launch: T,
  session: AgentPaneRestartSession
): T {
  const env = layRestartEnv(launch.env, session)
  const agentEnv = launch.launchConfig && layRestartEnv(launch.launchConfig.agentEnv, session)
  if (env === launch.env && agentEnv === launch.launchConfig?.agentEnv) {
    return launch
  }
  return {
    ...launch,
    env,
    ...(launch.launchConfig && agentEnv && { launchConfig: { ...launch.launchConfig, agentEnv } })
  }
}
