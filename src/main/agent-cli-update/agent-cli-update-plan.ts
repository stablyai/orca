// Composes the update plan for the CLI this host found, including an install it cannot replace.

import type { AgentCliUpdateAgent } from '../../shared/agent-launch/installation/agent-cli-update'
import {
  compareAppVersions,
  parseCliVersion
} from '../../shared/app-lifecycle/identity/app-version'
import { agentSessionInstallCommand } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import type { OwnAgentCli } from './agent-cli-own-install'
import {
  latestAgentCliRelease,
  npmReleaseNodeRange,
  type AgentCliReleaseSource
} from './agent-cli-latest-release'
import { cliNodeSatisfies } from './agent-cli-node-engine'
import { agentCliUpdaterLaunch } from './agent-cli-updater-environment'
import {
  agentCliUpdateDefinition,
  isNpmInstall,
  type AgentCliUpdatePlan
} from './agent-cli-update-agents'
import { agentCliUnwritableInstallNote } from './agent-cli-version-read-note'

// A launcher that runs a copy kept elsewhere doesn't need its own folder written.
function runsCopyElsewhere(agent: AgentCliUpdateAgent, cli: OwnAgentCli): boolean {
  const { updatesPackageCache, updatesOutsideLauncher } = agentCliUpdateDefinition(agent)
  return Boolean(updatesPackageCache || (updatesOutsideLauncher && !isNpmInstall(cli.realPath)))
}

// Whether this plan writes the installed file: the one-click self-update, npm, or the CLI's own
// command run by hand. Another tool's command or page doesn't.
function writesInstall(
  agent: AgentCliUpdateAgent,
  cli: OwnAgentCli,
  plan: AgentCliUpdatePlan
): boolean {
  return (
    !runsCopyElsewhere(agent, cli) &&
    (plan.runnable ||
      plan.command.startsWith('npm install -g ') ||
      plan.command.startsWith(`${cli.command} `))
  )
}

// The installer an old CLI without an update command is sent to adds a second copy beside a package.
function addsSecondCopy(agent: AgentCliUpdateAgent, plan: AgentCliUpdatePlan): boolean {
  return (
    !agentCliUpdateDefinition(agent).installerReplacesOlder &&
    !plan.runnable &&
    plan.command === agentSessionInstallCommand(agent, process.platform)
  )
}

// mise may name a version by its release tag (`rust-v0.177.4`) or with Cursor's commit hash.
function asCliReports(agent: AgentCliUpdateAgent, version: string): string {
  const parse = agentCliUpdateDefinition(agent).parseVersion ?? parseCliVersion
  return parse(/\d+\.\d+\.\d+.*$/.exec(version)?.[0]) ?? version
}

// A package speaks for the CLI only when both report one version: snapd owns every snap's launcher,
// and a mise Python whatever pip installed into it.
function managedPackageOf(
  agent: AgentCliUpdateAgent,
  cli: OwnAgentCli,
  version: string
): OwnAgentCli['managedPackage'] {
  const { managedPackage } = cli
  const packaged = managedPackage?.installedVersion
  if (!managedPackage || (packaged && asCliReports(agent, packaged) !== version)) {
    return undefined
  }
  if (managedPackage.ownsCommand) {
    return managedPackage
  }
  const plan = agentCliUpdateDefinition(agent).plan(version, cli.realPath, Boolean(cli.dshDesktop))
  return writesInstall(agent, cli, plan) || addsSecondCopy(agent, plan) ? managedPackage : undefined
}

export function updatePlan(
  agent: AgentCliUpdateAgent,
  cli: OwnAgentCli,
  version: string
): AgentCliUpdatePlan {
  const plan = agentCliUpdateDefinition(agent).plan(version, cli.realPath, Boolean(cli.dshDesktop))
  // A managed package updates through its manager, even for an account that could write the file.
  const managedPackage = managedPackageOf(agent, cli, version)
  if (managedPackage) {
    return { runnable: false, command: managedPackage.upgradeCommand }
  }
  if (!cli.unwritableDirectory || !writesInstall(agent, cli, plan)) {
    return plan
  }
  const message = agentCliUnwritableInstallNote(agent, cli.unwritableDirectory)
  // A client that predates `message` shows `command`.
  return { runnable: false, command: message, message }
}

/** Whether an npm install's own Node can run the newer `latest`; true when either side is unknown. */
async function runsRelease(
  cli: OwnAgentCli,
  source: AgentCliReleaseSource,
  installed: string,
  latest: string
): Promise<boolean> {
  if (
    source.kind !== 'npm' ||
    !isNpmInstall(cli.realPath) ||
    compareAppVersions(installed, latest) >= 0
  ) {
    return true
  }
  const range = npmReleaseNodeRange(source.package, latest)
  return !range || cliNodeSatisfies(cli, range)
}

/** The release this install can move to: its package manager's, else the agent's own feed. */
export async function latestReleaseFor(
  agent: AgentCliUpdateAgent,
  cli: OwnAgentCli,
  installed: string,
  afterUpdate = false
): Promise<string | null> {
  const managedPackage = managedPackageOf(agent, cli, installed)
  const definition = agentCliUpdateDefinition(agent)
  if (!managedPackage) {
    // Grok is asked as its update starts, or another Node on PATH could answer for it.
    const launch = await agentCliUpdaterLaunch(agent, cli)
    const source = definition.latest(installed, cli.realPath, {
      ...launch,
      ...(cli.dshDesktop ? { desktopBundled: true } : {})
    })
    const latest = await latestAgentCliRelease(source, afterUpdate)
    // An update that has run is judged by the release itself.
    return latest && !afterUpdate && !(await runsRelease(cli, source, installed, latest))
      ? null
      : latest
  }
  const offered = await managedPackage.candidateVersion(installed)
  const latest = offered && asCliReports(agent, offered)
  return definition.staysOnMajor &&
    managedPackage.overridesPin &&
    latest?.split('.')[0] !== installed.split('.')[0]
    ? null
    : latest
}
