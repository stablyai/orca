import { buildAgentStartupPlan } from '../../../../../shared/agent-launch/startup/tui-agent-startup'
import {
  planAgentCliArgsSuffix,
  resolveStartupShell,
  type AgentStartupShell
} from '../../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { isTuiAgentEnabled } from '../../../../../shared/agent-launch/catalog/tui-agent-selection'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { translate } from '@/i18n/i18n'

/** Validate user-fixable agent/arguments/input; the host’s agent.launch owns prompt delivery, never predictions here. */
export type SourceControlLaunchCheckResult = { ok: true } | { ok: false; error: string }

/** Where the agent runs, as the launch resolves it. */
export type SourceControlLaunchHost = {
  platform: NodeJS.Platform
  // SSH installs the CLI shim as orca; never apply the local Linux orca-ide rename to remote launches.
  isRemote: boolean
  /** The execution host's startup shell; undefined means that platform's default. */
  shell: AgentStartupShell | undefined
}

export function checkSourceControlAgentActionLaunch(args: {
  agent: TuiAgent | null
  commandInput: string
  detectedAgents: TuiAgent[]
  disabledAgents?: TuiAgent[]
  cmdOverrides?: Partial<Record<TuiAgent, string>>
  agentArgs?: string | null
<<<<<<< HEAD
  platform?: NodeJS.Platform
  terminalWindowsShell?: string | null
  // SSH installs the CLI shim as topo; never apply the local Linux topo-ide rename to remote launches.
  isRemote?: boolean
=======
  /** Null while the host's facts are withheld: its quoting is unknown, and the launch reports that host. */
  launchHost: SourceControlLaunchHost | null
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
}): SourceControlLaunchCheckResult {
  const agent = args.agent
  if (!agent) {
    return {
      ok: false,
      error: translate(
        'auto.lib.source.control.agent.action.plan.a7ac8717c7',
        'Choose an agent before starting.'
      )
    }
  }
  if (!isTuiAgentEnabled(agent, args.disabledAgents)) {
    return {
      ok: false,
      error: translate(
        'auto.lib.source.control.agent.action.plan.b96e091fc9',
        'The selected agent is disabled in Settings.'
      )
    }
  }
  if (!args.detectedAgents.includes(agent)) {
    return {
      ok: false,
      error: translate(
        'auto.lib.source.control.agent.action.plan.8eb541cc83',
        'The selected agent was not detected on this workspace host.'
      )
    }
  }

  if (!args.commandInput.trim()) {
    return {
      ok: false,
      error: translate(
        'auto.lib.source.control.agent.action.plan.46f1a2c9bd',
        'Command input is empty.'
      )
    }
  }

  if (!args.launchHost) {
    return { ok: true }
  }
  const { platform, isRemote } = args.launchHost
  const shell = resolveStartupShell(platform, args.launchHost.shell)
  const plannedArgs = planAgentCliArgsSuffix(args.agentArgs, shell)
  if (!plannedArgs.ok) {
    return { ok: false, error: plannedArgs.error }
  }
  // The agent's own command, prompt aside: an override or arguments it cannot build are the user's.
  const launchable = buildAgentStartupPlan({
    agent,
    prompt: '',
    cmdOverrides: args.cmdOverrides ?? {},
    platform,
    shell,
    isRemote,
    agentArgs: args.agentArgs,
    allowEmptyPromptLaunch: true
  })
  if (!launchable) {
    return {
      ok: false,
      error: translate(
        'auto.lib.source.control.agent.action.plan.3f0ea9aa0d',
        'Could not build the agent launch command.'
      )
    }
  }
  return { ok: true }
}
