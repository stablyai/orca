// Composes the update plan for the CLI this host found, including an install it cannot replace.

import type { AgentCliUpdateAgent } from '../../shared/agent-launch/installation/agent-cli-update'
import type { OwnAgentCli } from './agent-cli-own-install'
import { latestAgentCliRelease } from './agent-cli-latest-release'
import {
  agentCliUpdateDefinition,
  isNpmInstall,
  type AgentCliUpdatePlan
} from './agent-cli-update-agents'
import { agentCliUnwritableInstallNote } from './agent-cli-version-read-note'

// Whether this plan writes the installed file: the one-click self-update, npm, or the CLI's own
// command run by hand. Another tool's command or page doesn't.
function writesInstall(
  agent: AgentCliUpdateAgent,
  cli: OwnAgentCli,
  plan: AgentCliUpdatePlan
): boolean {
  const definition = agentCliUpdateDefinition(agent)
  // A launcher that runs a copy kept elsewhere doesn't need its own folder written.
  const runsCopyElsewhere =
    definition.updatesPackageCache ||
    (definition.updatesOutsideLauncher && !isNpmInstall(cli.realPath))
  return (
    !runsCopyElsewhere &&
    (plan.runnable ||
      plan.command.startsWith('npm install -g ') ||
      plan.command.startsWith(`${cli.command} `))
  )
}

// A system package speaks for the CLI only when both report one version (snapd owns every snap's launcher).
function systemPackageOf(
  agent: AgentCliUpdateAgent,
  cli: OwnAgentCli,
  version: string
): OwnAgentCli['systemPackage'] {
  const { systemPackage } = cli
  return systemPackage?.installedVersion === version &&
    writesInstall(agent, cli, agentCliUpdateDefinition(agent).plan(version, cli.realPath))
    ? systemPackage
    : undefined
}

export function updatePlan(
  agent: AgentCliUpdateAgent,
  cli: OwnAgentCli,
  version: string
): AgentCliUpdatePlan {
  const plan = agentCliUpdateDefinition(agent).plan(version, cli.realPath)
  // A system package updates through its manager, even for an account that could write the file.
  const systemPackage = systemPackageOf(agent, cli, version)
  if (systemPackage) {
    return { runnable: false, command: systemPackage.upgradeCommand }
  }
  if (!cli.unwritableDirectory || !writesInstall(agent, cli, plan)) {
    return plan
  }
  const message = agentCliUnwritableInstallNote(agent, cli.unwritableDirectory)
  // A client that predates `message` shows `command`.
  return { runnable: false, command: message, message }
}

/** The release this install can move to: its package manager's, else the agent's own feed. */
export function latestReleaseFor(
  agent: AgentCliUpdateAgent,
  cli: OwnAgentCli,
  installed: string
): Promise<string | null> {
  const systemPackage = systemPackageOf(agent, cli, installed)
  return systemPackage
    ? Promise.resolve(systemPackage.candidateVersion)
    : latestAgentCliRelease(
        agentCliUpdateDefinition(agent).latest(installed, cli.realPath, cli.env)
      )
}

export function planCommand(cli: OwnAgentCli, plan: AgentCliUpdatePlan): string {
  return plan.runnable ? [cli.command, ...plan.args].join(' ') : plan.command
}
