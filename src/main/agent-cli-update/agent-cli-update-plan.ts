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
  // A launcher that runs a copy kept elsewhere doesn't need its own folder written.
  const runsCopyElsewhere =
    definition.updatesPackageCache ||
    (definition.updatesOutsideLauncher && !isNpmInstall(cli.realPath))
  if (!directory || runsCopyElsewhere) {
    return plan
  }
  // Another tool's command or page stays; npm and the CLI's own command can't write there either.
  const writesInstall =
    plan.runnable ||
    plan.command.startsWith('npm install -g ') ||
    plan.command.startsWith(`${cli.command} `)
  if (!writesInstall) {
    return plan
  }
  const message = agentCliUnwritableInstallNote(agent, directory)
  // A client that predates `message` shows `command`.
  return { runnable: false, command: message, message }
}

export function planCommand(cli: OwnAgentCli, plan: AgentCliUpdatePlan): string {
  return plan.runnable ? [cli.command, ...plan.args].join(' ') : plan.command
}
