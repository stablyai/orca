import { access, readdir, rm, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import {
  getAgentHookConfigPaths,
  type AgentHookInstallStatus
} from '../../shared/agent-hook-listener/configuration/agent-hook-types'
import { isManagedAgentHookTarget } from '../../shared/agent-hook-listener/configuration/managed-agent-hook-targets'
import type { CliInstallStatus } from '../../shared/cli/cli-install-types'
import type { AgentLaunchProfileSettings } from '../../shared/agent-launch/choices/tui-agent-launch-defaults'
import type { ServeServiceRun } from '../../shared/remote-runtime/serve-supervisor/serve-service-unit-removal'
import type {
  OrcaUninstallAgentEntry,
  OrcaUninstallHostEntry,
  OrcaUninstallPlan,
  OrcaUninstallSimpleEntry,
  OrcaUninstallStep
} from '../../shared/uninstall/orca-uninstall-types'
import {
  getManagedAgentHookStatuses,
  removeManagedAgentHooks
} from '../agent-hooks/installation/managed-agent-hook-controls'
import {
  findPluginHookFiles,
  removePluginHookFiles,
  type PluginHookFiles
} from '../agent-hooks/installation/opencode-pi-plugin-hook-files'
import type { OrcaInstallIdentity } from './orca-install-identity'
import { forgetClaudeAgentViewMarkers } from '../claude/agent-view/agent-view-uninstall'
import { collapseHomePath } from '../../shared/skills/bundled/bundled-skill-locations'
import { isOrcaOwnedCli, runCliCommand } from './orca-uninstall-cli'
import { approvedAgentHookPaths } from './orca-uninstall-plan-diff'
import { describeOrcaUninstallPath } from './orca-uninstall-path-display'
import {
  runBackgroundService,
  runTerminalDaemon,
  serviceEntry,
  terminalDaemonEntry
} from './orca-uninstall-background-processes'
import {
  disableHooksFailedDetail,
  hooksStillPresentDetail,
  hostNotConnectedDetail,
  otherBuildUsesHooksDetail,
  otherBuildUsesScriptsDetail,
  stillUsedByAgentsDetail
} from './orca-uninstall-detail-copy'
import { orcaUninstallErrorText as errorText } from './orca-uninstall-error-text'

/** What the desktop app supplies to the cleanup. */
export type OrcaUninstallHost = {
  platform: NodeJS.Platform
  homeDir: string
  userDataPath: string
  uid: number
  identity: OrcaInstallIdentity
  /** Persists `agentStatusHooksEnabled: false`, so startup reconciliation cannot reinstall. */
  disableAgentStatusHooks: () => Promise<void>
  /** Where agents' launch settings run them, so hooks installed there are removed too. */
  launchSettings?: AgentLaunchProfileSettings
  /** Null when this host cannot read the `orca` command registration. */
  getCliStatus: () => Promise<CliInstallStatus | null>
  removeCli: (confirmedPath: string) => Promise<CliInstallStatus>
  listHosts: () => Promise<OrcaUninstallHostEntry[]>
  removeHostHooks: (hostId: string) => Promise<void>
  runServiceManager?: ServeServiceRun
  listTerminalDaemonTargets: () => Promise<string[]>
  /** Ends the daemon and every terminal it runs; throws if one is still running. */
  stopTerminalDaemon: (approvedTargets: readonly string[]) => Promise<void>
}

const PLUGIN_AGENTS: ReadonlySet<string> = new Set(['opencode', 'pi', 'omp', 'prime-agent'])

/** Read-only: lists what Orca added outside its own folders. */
export async function buildOrcaUninstallPlan(host: OrcaUninstallHost): Promise<OrcaUninstallPlan> {
  const registry = await getManagedAgentHookStatuses(host.launchSettings ?? {})
  const plugins = await findPluginHookFiles({ homeDir: host.homeDir })
  const hermes = registry.find((status) => status.agent === 'hermes')
  const inventoryError =
    hermes?.state === 'error' || hermes?.state === 'partial' ? hermes.detail : null
  const agents: OrcaUninstallAgentEntry[] = [
    ...registry
      .filter((status) => status.managedHooksPresent || (status === hermes && inventoryError))
      .map((status) => ({
        agent: status.agent,
        paths: getAgentHookConfigPaths(status),
        error: status === hermes ? inventoryError : null
      })),
    ...plugins
  ].map(({ agent, paths, error }) => ({
    agent,
    paths: paths.map((path) => describeOrcaUninstallPath(path, host)),
    state: error ? 'error' : 'present',
    detail: error ? errorText(error) : null
  }))
  const cli = await host.getCliStatus()
  const scripts = join(host.homeDir, '.orca', 'agent-hooks')
  const scriptsMissing = await access(scripts).catch(() => true)
  return {
    installKind: host.identity.installKind,
    agents,
    cliCommand: isOrcaOwnedCli(cli)
      ? {
          commandName: cli.commandName,
          commandPath: cli.commandPath ?? undefined,
          location: cli.commandPath
            ? collapseHomePath(cli.commandPath, host.homeDir)
            : cli.commandName,
          state: 'present',
          detail: null
        }
      : null,
    backgroundService: await serviceEntry(host),
    hookScripts: !scriptsMissing
      ? { location: collapseHomePath(scripts, host.homeDir), state: 'present', detail: null }
      : null,
    hosts: await host.listHosts(),
    terminalDaemon: await terminalDaemonEntry(host),
    otherOrcaBuildName: host.identity.otherOrcaBuildName,
    appPath: host.identity.appPath,
    removeAppCommand: host.identity.removeAppCommand
  }
}

function isPending(
  entry: { state: string },
  only: ReadonlySet<string> | null,
  id: string
): boolean {
  return entry.state !== 'removed' && (only === null || only.has(id))
}

function registryOutcome(
  status: AgentHookInstallStatus | undefined
): Pick<OrcaUninstallAgentEntry, 'state' | 'detail'> {
  if (status?.state === 'error' || status?.managedHooksPresent) {
    return { state: 'error', detail: status.detail ?? hooksStillPresentDetail() }
  }
  return { state: 'removed', detail: null }
}

async function runAgentHooks(
  plan: OrcaUninstallPlan,
  host: OrcaUninstallHost,
  only: ReadonlySet<string> | null
): Promise<OrcaUninstallAgentEntry[]> {
  const pending = plan.agents.filter((entry) => isPending(entry, only, entry.agent))
  if (pending.length === 0) {
    return plan.agents
  }
  const update = (
    outcome: (
      entry: OrcaUninstallAgentEntry
    ) => Pick<OrcaUninstallAgentEntry, 'state' | 'detail' | 'targetChange'>
  ): OrcaUninstallAgentEntry[] =>
    plan.agents.map((entry) =>
      pending.includes(entry) ? { ...entry, targetChange: undefined, ...outcome(entry) } : entry
    )
  const otherBuild = plan.otherOrcaBuildName
  if (otherBuild) {
    return update(() => ({ state: 'kept-shared', detail: otherBuildUsesHooksDetail(otherBuild) }))
  }
  try {
    await host.disableAgentStatusHooks()
  } catch (error) {
    const detail = disableHooksFailedDetail(errorText(error))
    return update(() => ({ state: 'error', detail }))
  }
  const changed = new Set<string>()
  const assertApprovedPaths = approvedAgentHookPaths(pending, host.homeDir, changed)
  const pluginRemovals = new Map<string, PluginHookFiles>(
    (
      await removePluginHookFiles({
        homeDir: host.homeDir,
        agents: pending.map((entry) => entry.agent),
        assertApprovedPaths
      })
    ).map((removal) => [removal.agent, removal])
  )
  const removed = await removeManagedAgentHooks({
    agents: pending.map((entry) => entry.agent).filter(isManagedAgentHookTarget),
    assertApprovedPaths,
    launchSettings: host.launchSettings
  })
  const statuses = new Map<string, AgentHookInstallStatus>(
    removed.map((status) => [status.agent, status])
  )
  const claude = statuses.get('claude')
  if (claude && registryOutcome(claude).state === 'removed') {
    await forgetClaudeAgentViewMarkers().catch(() => {})
  }
  return update((entry) => {
    if (changed.has(entry.agent)) {
      return { state: 'error', targetChange: 'hook-paths', detail: hooksStillPresentDetail() }
    }
    const plugin = pluginRemovals.get(entry.agent)
    if (plugin) {
      return plugin.error
        ? { state: 'error', detail: errorText(plugin.error) }
        : { state: 'removed', detail: null }
    }
    return PLUGIN_AGENTS.has(entry.agent)
      ? { state: 'removed', detail: null }
      : registryOutcome(statuses.get(entry.agent))
  })
}

async function runHookScripts(
  plan: OrcaUninstallPlan,
  host: OrcaUninstallHost
): Promise<OrcaUninstallSimpleEntry | null> {
  const entry = plan.hookScripts
  if (!entry || entry.state === 'removed') {
    return entry
  }
  if (plan.otherOrcaBuildName) {
    return {
      ...entry,
      state: 'kept-shared',
      detail: otherBuildUsesScriptsDetail(plan.otherOrcaBuildName)
    }
  }
  try {
    // A retry may run long after the plan was captured. Unreadable hooks may still invoke these files.
    const live = await getManagedAgentHookStatuses(host.launchSettings ?? {})
    const references = new Set([
      ...plan.agents
        .filter((agent) => agent.state !== 'removed' && !PLUGIN_AGENTS.has(agent.agent))
        .map(({ agent }) => agent),
      ...live
        .filter((status) => status.managedHooksPresent || status.state !== 'not_installed')
        .map(({ agent }) => agent)
    ])
    if (references.size) {
      return {
        ...entry,
        state: 'kept-shared',
        detail: stillUsedByAgentsDetail([...references].join(', '))
      }
    }
    const dir = join(host.homeDir, '.orca', 'agent-hooks')
    await rm(dir, { recursive: true, force: true })
    const orcaDir = join(host.homeDir, '.orca')
    if ((await readdir(orcaDir).catch(() => ['?'])).length === 0) {
      await rmdir(orcaDir)
    }
    return { ...entry, state: 'removed', detail: null }
  } catch (error) {
    return { ...entry, state: 'error', detail: errorText(error) }
  }
}

async function runSshHosts(
  plan: OrcaUninstallPlan,
  host: OrcaUninstallHost,
  only: ReadonlySet<string> | null
): Promise<OrcaUninstallHostEntry[]> {
  const results: OrcaUninstallHostEntry[] = []
  for (const entry of plan.hosts) {
    if (!isPending(entry, only, entry.hostId)) {
      results.push(entry)
      continue
    }
    // A Retry targets the host, so try it even if it was offline when the plan was built.
    if (!entry.connected && only === null) {
      results.push({ ...entry, state: 'needs-user', detail: hostNotConnectedDetail() })
      continue
    }
    try {
      await host.removeHostHooks(entry.hostId)
      results.push({ ...entry, connected: true, state: 'removed', detail: null })
    } catch (error) {
      results.push({
        ...entry,
        state: entry.connected ? 'error' : 'needs-user',
        detail: errorText(error)
      })
    }
  }
  return results
}

/** Runs one step and returns the whole plan with that step's entries updated. */
export async function runOrcaUninstallStep(
  approved: OrcaUninstallPlan,
  step: OrcaUninstallStep,
  host: OrcaUninstallHost,
  only?: readonly string[]
): Promise<OrcaUninstallPlan> {
  // A retry may discover a sibling build, but it cannot expand the approved removals.
  const plan = {
    ...approved,
    otherOrcaBuildName: host.identity.otherOrcaBuildName ?? approved.otherOrcaBuildName
  }
  const filter = only && only.length > 0 ? new Set(only) : null
  switch (step) {
    case 'agent-hooks': {
      const updated = { ...plan, agents: await runAgentHooks(plan, host, filter) }
      // A retry can release the last reference even if Settings has already closed.
      if (
        plan.hookScripts?.state === 'kept-shared' &&
        !updated.agents.some((agent) => agent.targetChange)
      ) {
        updated.hookScripts = await runHookScripts(updated, host)
      }
      return updated
    }
    case 'cli-command':
      return { ...plan, cliCommand: await runCliCommand(plan, host) }
    case 'background-service':
      return { ...plan, backgroundService: await runBackgroundService(plan, host) }
    case 'hook-scripts':
      return { ...plan, hookScripts: await runHookScripts(plan, host) }
    case 'ssh-hosts':
      return { ...plan, hosts: await runSshHosts(plan, host, filter) }
    case 'terminal-daemon':
      return { ...plan, terminalDaemon: await runTerminalDaemon(plan, host) }
  }
}
