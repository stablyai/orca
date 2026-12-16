// Composes the update plan for the CLI this host found, including an install it cannot replace.

import type { AgentCliUpdateAgent } from '../../shared/agent-launch/installation/agent-cli-update'
import type { OwnAgentCli } from './agent-cli-own-install'
import {
  agentCliUpdateDefinition,
  isNpmInstall,
  type AgentCliUpdatePlan
} from './agent-cli-update-agents'
import { agentCliUnwritableInstallNote } from './agent-cli-version-read-note'

export function updatePlan(
  agent: AgentCliUpdateAgent,
  cli: OwnAgentCli,
  version: string
): AgentCliUpdatePlan {
  const definition = agentCliUpdateDefinition(agent)
  const plan = definition.plan(version, cli.realPath)
  const directory = cli.unwritableDirectory
  if (!directory || (definition.updatesPackageCache && isNpmInstall(cli.realPath))) {
    return plan
  }
  // A package manager's own command stays; npm's can't write there either.
  if (!plan.runnable && !plan.command.startsWith('npm install -g ')) {
    return plan
  }
  return {
    runnable: false,
    command: '',
    message: agentCliUnwritableInstallNote(agent, directory)
  }
}

export function planCommand(cli: OwnAgentCli, plan: AgentCliUpdatePlan): string {
  return plan.runnable ? [cli.command, ...plan.args].join(' ') : plan.command
}
