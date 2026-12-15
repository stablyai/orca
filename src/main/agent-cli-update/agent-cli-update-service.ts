// Finds and runs updates for the user's own agent CLIs on this host.

import { installedVersion, forgetInstalledVersion } from './agent-cli-installed-version'
import { homedir } from 'node:os'
import { resolveAgentCliUpdateMode } from '../../shared/updater/agent-cli-update-mode'
import {
  isAgentCliUpdateAgent,
  LEGACY_AGENT_CLI_UPDATE_AGENTS,
  type AgentCliUpdateAgent,
  type AgentCliUpdateCheckResult,
  type AgentCliUpdateRunResult
} from '../../shared/agent-launch/installation/agent-cli-update'
import {
  compareAppVersions,
  isValidAppVersion
} from '../../shared/app-lifecycle/identity/app-version'
import { isTuiAgentEnabled } from '../../shared/agent-launch/catalog/tui-agent-selection'
import { agentModelCatalogStore } from '../native-chat/agent-model-catalog/agent-model-catalog-store'
import {
  findOwnAgentCli,
  type AgentCliUpdateSettings,
  type OwnAgentCli
} from './agent-cli-own-install'
import { invalidateAgentCliReleaseCache, latestAgentCliRelease } from './agent-cli-latest-release'
import { buildAgentCliCheck, type AgentCliCheck } from './agent-cli-channel-lag'
import {
  refreshModelRequirementsOnDemand,
  type AgentCliModelRequirementList
} from './agent-cli-model-requirements'
import {
  agentCliUpdateDefinition,
  isNpmInstall,
  type AgentCliUpdatePlan
} from './agent-cli-update-agents'
import { checkThroughGate, updateThroughGate } from './agent-cli-update-gate'
import { runAgentCliUpdater, type UpdaterRun } from './agent-cli-updater-process'
import { PrioritySemaphore } from '../../shared/concurrency/priority-semaphore'
import { plainUpdaterOutput } from './agent-cli-updater-output'
import { agentCliUpdaterEnvironment } from './agent-cli-updater-environment'
import { AGENT_CLI_UPDATES_AT_ONCE } from '../../shared/agent-launch/installation/agent-cli-update-runs'
import { notifyAgentCliUpdateFinished } from './agent-cli-update-events'
import { agentCliVersionReadNote } from './agent-cli-version-read-note'

export {
  announceAgentCliUpdatesFinished,
  onAgentCliUpdateFinished
} from './agent-cli-update-events'

// Each update installs a whole CLI (often through npm); the host's own bound, since a desktop and phones
// each start up to AGENT_CLI_UPDATES_AT_ONCE.
const installers = new PrioritySemaphore(AGENT_CLI_UPDATES_AT_ONCE)

const checks = new Map<AgentCliUpdateAgent, Promise<AgentCliCheck>>()
type AutoUpdate = {
  cli: OwnAgentCli
  targetVersion: string
  signal: AbortSignal
  onStart: () => void
  admit: (cli: OwnAgentCli, version: string) => Promise<boolean>
}
type Run = { manual?: AgentCliUpdateSettings; auto?: AutoUpdate; started: boolean }
const runs = new Map<AgentCliUpdateAgent, { run: Run; result: Promise<AgentCliUpdateRunResult> }>()
// Calls of checkAgentCliUpdates not yet answered, with the agents updated while they were out.
const answering = new Set<{
  agents: readonly AgentCliUpdateAgent[]
  updated: Set<AgentCliUpdateAgent>
}>()

function updatePlan(agent: AgentCliUpdateAgent, cli: OwnAgentCli, version: string) {
  return agentCliUpdateDefinition(agent).plan(version, cli.realPath)
}

function planCommand(cli: OwnAgentCli, plan: AgentCliUpdatePlan): string {
  return plan.runnable ? [cli.command, ...plan.args].join(' ') : plan.command
}

function latestRelease(
  agent: AgentCliUpdateAgent,
  installed: string,
  realPath: string,
  env: Readonly<Record<string, string>>
): Promise<string | null> {
  return latestAgentCliRelease(agentCliUpdateDefinition(agent).latest(installed, realPath, env))
}

async function readReleaseState(
  agent: AgentCliUpdateAgent,
  cli: OwnAgentCli,
  recheck: boolean
): Promise<{ version: string; latest: string; behind: boolean } | null> {
  const version = await installedVersion(agent, cli, recheck)
  // Which release line is latest can depend on the installed major and installation channel.
  const latest = version ? await latestRelease(agent, version, cli.realPath, cli.env) : null
  if (!version || !latest) {
    return null
  }
  return { version, latest, behind: compareAppVersions(version, latest) < 0 }
}

async function readAgentCliUpdate(
  agent: AgentCliUpdateAgent,
  settings: AgentCliUpdateSettings,
  list?: AgentCliModelRequirementList
): Promise<AgentCliCheck> {
  const cli = await findOwnAgentCli(agent, settings)
  if (!cli) {
    return null
  }
  let release = await readReleaseState(agent, cli, false)
  if (release?.behind && agentCliUpdateDefinition(agent).updatesOutsideLauncher) {
    release = await readReleaseState(agent, cli, true)
  }
  if (!release) {
    return null
  }
  const { version, latest, behind } = release
  return buildAgentCliCheck(
    agent,
    cli,
    version,
    latest,
    behind,
    (models) => {
      const plan = updatePlan(agent, cli, version)
      return {
        agent,
        installedVersion: version,
        latestVersion: latest,
        command: planCommand(cli, plan),
        runnable: plan.runnable,
        ...(models ? { models } : {})
      }
    },
    list
  )
}

/** Enabled agents among `requested` whose own CLI is behind its latest release, and those read at it. */
export async function checkAgentCliUpdates(
  settings: AgentCliUpdateSettings,
  requested: readonly string[] = LEGACY_AGENT_CLI_UPDATE_AGENTS,
  options?: { refreshModelList?: boolean }
): Promise<AgentCliUpdateCheckResult & { current: AgentCliUpdateAgent[] }> {
  if (resolveAgentCliUpdateMode(settings) === 'off') {
    return { updates: [], current: [] }
  }
  const agents = [...new Set(requested)].filter(
    (agent): agent is AgentCliUpdateAgent =>
      isAgentCliUpdateAgent(agent) && isTuiAgentEnabled(agent, settings.disabledTuiAgents)
  )
  if (agents.length === 0) {
    return { updates: [], current: [] }
  }
  let list: AgentCliModelRequirementList | undefined
  if (options?.refreshModelList) {
    const refreshed = await refreshModelRequirementsOnDemand()
    list = refreshed.list
    if (refreshed.changed) {
      invalidateAgentCliReleaseCache()
      checks.clear()
    }
  }
  const call = { agents, updated: new Set<AgentCliUpdateAgent>() }
  answering.add(call)
  try {
    const reads = await Promise.all(agents.map((agent) => sharedCheck(agent, settings, list)))
    // An agent updated while this was out is read again, after its update.
    while (call.updated.size > 0) {
      const again = [...call.updated]
      call.updated.clear()
      const fresh = await Promise.all(again.map((agent) => sharedCheck(agent, settings)))
      again.forEach((agent, index) => {
        reads[agents.indexOf(agent)] = fresh[index]
      })
    }
    const channelLags = reads.flatMap((read) => (read?.channelLag ? [read.channelLag] : []))
    return {
      updates: reads.flatMap((read) => (read?.update ? [read.update] : [])),
      current: agents.filter((_agent, index) => reads[index]?.current === true),
      ...(channelLags.length > 0 ? { channelLags } : {})
    }
  } finally {
    answering.delete(call)
  }
}

/** Clients asking at once share one read of each agent. */
function sharedCheck(
  agent: AgentCliUpdateAgent,
  settings: AgentCliUpdateSettings,
  list?: AgentCliModelRequirementList
): Promise<AgentCliCheck> {
  let check = checks.get(agent)
  if (!check) {
    check = checkThroughGate(agent, () => readAgentCliUpdate(agent, settings, list))
      .catch((error: unknown) => {
        console.warn(`[agent-cli-update] ${agent} not checked:`, error)
        return null
      })
      .finally(() => {
        if (checks.get(agent) === check) {
          checks.delete(agent)
        }
      })
    checks.set(agent, check)
  }
  return check
}

async function updateAgentCli(
  agent: AgentCliUpdateAgent,
  settings: AgentCliUpdateSettings,
  run: Run
): Promise<AgentCliUpdateRunResult> {
  const cli = run.auto?.cli ?? (await findOwnAgentCli(agent, settings))
  if (!cli) {
    return { ok: false, output: `No ${agent} command of your own was found on this computer.` }
  }
  const version = await installedVersion(agent, cli, run.auto ? 'fresh' : false)
  if (run.auto && (!version || !isValidAppVersion(version))) {
    return { ok: false, output: "Couldn't verify update" }
  }
  // An unread version compares equal to every gate, so the agent's own update still runs.
  const plan = updatePlan(agent, cli, version ?? '')
  if (!plan.runnable) {
    return { ok: false, output: `Run this to update:\n${plan.command}` }
  }
  const command = planCommand(cli, plan)
  let result: UpdaterRun
  const release = await installers.acquire(() => (run.manual ? 0 : 1), run.auto?.signal)
  try {
    const { auto } = run
    if (
      auto &&
      (!version || auto.signal.aborted || !(await auto.admit(cli, version)) || auto.signal.aborted)
    ) {
      return { ok: false, output: 'Update deferred' }
    }
    run.started = true
    run.auto?.onStart()
    result = await runAgentCliUpdater({
      program: cli.program,
      args: plan.args,
      cwd: homedir(),
      env: agentCliUpdaterEnvironment(agent, cli.env),
      // npm prints nothing while it downloads, and its install can outlast the idle stop; killing it
      // mid-install leaves the CLI it replaced without the binary it needs.
      idleStop: !isNpmInstall(cli.realPath)
    })
  } catch (error) {
    return { ok: false, output: error instanceof Error ? error.message : String(error), command }
  } finally {
    release()
    if (run.started) {
      agentModelCatalogStore.expireLaunchScopes((catalogAgent) => catalogAgent === agent)
    }
  }
  // The update may move the binary or leave its launcher untouched, so the CLI a new chat finds is read anew.
  const updated = (await findOwnAgentCli(agent, settings).catch(() => null)) ?? cli
  forgetInstalledVersion(cli)
  const after = await installedVersion(agent, updated, 'fresh')
  const target = run.auto?.targetVersion
  if (target) {
    if (!after || !isValidAppVersion(after) || compareAppVersions(after, target) < 0) {
      return { ok: false, output: "Couldn't verify update", command }
    }
    return { ok: true }
  }
  // Spinners and colours mean nothing outside a terminal; every client shows this as plain text.
  const output = [result.stdout, result.stderr, result.stoppedBecause ?? '']
    .map((text) => plainUpdaterOutput(text))
    .filter(Boolean)
    .join('\n')
  const latest = after ? await latestRelease(agent, after, updated.realPath, updated.env) : null
  // The version decides when readable: a failed run that leaves the CLI at the latest release is done
  // (e.g. a wrapper around a desktop app's CLI), and a clean exit still behind it (e.g. Homebrew) is not.
  const current =
    after && latest
      ? compareAppVersions(after, latest) >= 0
      : result.code === 0 && result.stoppedBecause === null
  if (current) {
    return { ok: true }
  }
  // Names the copy Topo reads, so an update that landed in another install (e.g. one shadowed by an
  // earlier PATH entry) is visible in the failure view.
  const location =
    updated.realPath === updated.program
      ? updated.program
      : `${updated.program} (${updated.realPath})`
  const reads = agentCliVersionReadNote(agent, location, after, latest)
  return { ok: false, output: [output, reads].filter(Boolean).join('\n\n'), command }
}

<<<<<<< HEAD
// In this host's UI language, as its notifications are; a headless host sends the English.
function versionReadNote(
  agent: AgentCliUpdateAgent,
  location: string,
  version: string | null,
  latest: string | null
): string {
  const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
  const product = AGENT_CLI_PRODUCT_NAMES[agent]
  if (!version) {
    return translate(
      'agentCliUpdate.unreadAfterUpdate',
      'Topo could not read the version of {{location}} after the update.',
      { location }
    )
  }
  if (!latest) {
    return translate(
      'agentCliUpdate.readsVersion',
      'Topo reads {{agent}} {{version}} from {{location}}.',
      { agent: product, version, location }
    )
  }
  return translate(
    'agentCliUpdate.readsBehindLatest',
    'Topo reads {{agent}} {{version}} from {{location}}; the latest release is {{latest}}.',
    { agent: product, version, location, latest }
  )
}

=======
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
/** Joins an update of `agent` already running on this host. */
export function runAgentCliUpdate(
  agent: AgentCliUpdateAgent,
  settings: AgentCliUpdateSettings,
  auto?: AutoUpdate
): Promise<AgentCliUpdateRunResult> {
  const existing = runs.get(agent)
  if (existing) {
    if (!auto && existing.run.auto && !existing.run.started) {
      existing.run.manual = settings
      existing.run.auto = undefined
    }
    return existing.result
  }
  const run: Run = { manual: auto ? undefined : settings, auto, started: false }
  // Later checks start their own read behind the update, and calls already out read this agent again.
  checks.delete(agent)
  for (const call of answering) {
    if (call.agents.includes(agent)) {
      call.updated.add(agent)
    }
  }
  const result = updateThroughGate(agent, async () => {
    const first = updateAgentCli(agent, run.manual ?? settings, run)
    if (!run.auto) {
      return first
    }
    // Opt-out can cancel the queued permit while a manual caller is joining.
    const answer = await first.catch(() => ({ ok: false as const, output: 'Update deferred' }))
    return run.manual && !run.started ? updateAgentCli(agent, run.manual, run) : answer
  }).finally(() => {
    runs.delete(agent)
    if (!auto || run.started) {
      notifyAgentCliUpdateFinished(agent)
    }
  })
  runs.set(agent, { run, result })
  return result
}
