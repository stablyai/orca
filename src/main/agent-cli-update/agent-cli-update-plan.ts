// Composes the update plan for the CLI this host found, including an install it cannot replace.

import { posix, win32 } from 'node:path'
import type { AgentCliUpdateAgent } from '../../shared/agent-launch/installation/agent-cli-update'
import { isPathInsideOrEqual } from '../../shared/file-access/cross-platform-path'
import { parseCliVersion } from '../../shared/app-lifecycle/identity/app-version'
import { agentSessionInstallCommand } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import type { OwnAgentCli } from './agent-cli-own-install'
import { latestAgentCliRelease } from './agent-cli-latest-release'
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
  const plan = agentCliUpdateDefinition(agent).plan(version, cli.realPath)
  return writesInstall(agent, cli, plan) || addsSecondCopy(agent, plan) ? managedPackage : undefined
}

function detectedPackageManagerPrefix(cli: OwnAgentCli, platform: NodeJS.Platform): string | null {
  if (cli.packageManager) {
    const path = platform === 'win32' ? win32 : posix
    const binDir = cli.packageManager.folder ?? path.dirname(cli.packageManager.link)
    const prefix = path.dirname(binDir)
    return prefix && prefix !== '.' && prefix !== binDir ? prefix : null
  }
  if (platform === 'win32') {
    const dir = win32.dirname(cli.program)
    if (dir && dir !== '.' && isPathInsideOrEqual(win32.join(dir, 'node_modules'), cli.realPath)) {
      return dir
    }
  }
  return null
}

function resolvePackageManagerUpdatePlan(
  cli: OwnAgentCli,
  plan: AgentCliUpdatePlan,
  platform: NodeJS.Platform = process.platform
): AgentCliUpdatePlan {
  if (!plan.runnable || !plan.runner) {
    return plan
  }
  const prefix = detectedPackageManagerPrefix(cli, platform)
  if (!prefix) {
    return { runnable: false, command: [plan.runner, ...plan.args].join(' ') }
  }
  if (cli.packageManager?.kind === 'bun' && plan.runner === 'npm' && plan.args[0] === 'install') {
    return { runnable: true, runner: 'bun', prefix, args: ['add', ...plan.args.slice(1)] }
  }
  if (plan.runner === 'npm' && plan.args[0] === 'install' && plan.args[1] === '-g') {
    return {
      runnable: true,
      runner: 'npm',
      prefix,
      args: ['install', '-g', '--prefix', prefix, ...plan.args.slice(2)]
    }
  }
  return { ...plan, prefix }
}

export function updatePlan(
  agent: AgentCliUpdateAgent,
  cli: OwnAgentCli,
  version: string,
  platform: NodeJS.Platform = process.platform
): AgentCliUpdatePlan {
  const rawPlan = agentCliUpdateDefinition(agent).plan(version, cli.realPath)
  // A managed package updates through its manager, even for an account that could write the file.
  const managedPackage = managedPackageOf(agent, cli, version)
  if (managedPackage) {
    return { runnable: false, command: managedPackage.upgradeCommand }
  }
  const plan = resolvePackageManagerUpdatePlan(cli, rawPlan, platform)
  if (!cli.unwritableDirectory || !writesInstall(agent, cli, plan)) {
    return plan
  }
  const message = agentCliUnwritableInstallNote(agent, cli.unwritableDirectory)
  // A client that predates `message` shows `command`.
  return { runnable: false, command: message, message }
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
    return latestAgentCliRelease(definition.latest(installed, cli.realPath, launch), afterUpdate)
  }
  const offered = await managedPackage.candidateVersion(installed)
  const latest = offered && asCliReports(agent, offered)
  return definition.staysOnMajor &&
    managedPackage.overridesPin &&
    latest?.split('.')[0] !== installed.split('.')[0]
    ? null
    : latest
}
