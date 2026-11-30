// Composes the update plan for the CLI this host found, including an install it cannot replace.

import type { AgentCliUpdateAgent } from '../../shared/agent-launch/installation/agent-cli-update'
import type { OwnAgentCli } from './agent-cli-own-install'
import {
  agentCliUpdateDefinition,
  planForNpmPackageInstall,
  type AgentCliUpdatePlan
} from './agent-cli-update-agents'

export function updatePlan(
  agent: AgentCliUpdateAgent,
  cli: OwnAgentCli,
  version: string
): AgentCliUpdatePlan {
  return planForNpmPackageInstall(
    agentCliUpdateDefinition(agent).plan(version, cli.realPath),
    cli.npmPackage
  )
}

export function planCommand(cli: OwnAgentCli, plan: AgentCliUpdatePlan): string {
  return plan.runnable ? [cli.command, ...plan.args].join(' ') : plan.command
}
