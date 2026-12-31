// Finds and runs updates for the user's own agent CLIs on this host.

import { installedVersion, forgetInstalledVersion, cliRelease } from './agent-cli-installed-version'
import { verifyLocal, type LocalBinding } from './agent-cli-local-update'
import { homedir } from 'node:os'
import {
  getActiveAgentCliPolicy,
  captureAgentCliPolicy
} from '../orca-profiles/cloud-auth/active-team-capabilities'
import { effectiveAgentCliUpdateMode } from '#shared/updater/agent-cli-update-mode'
import {
  isAgentCliUpdateAgent,
  LEGACY_AGENT_CLI_UPDATE_AGENTS,
  type AgentCliUpdateAgent,
  type AgentCliUpdateCheckResult,
  type AgentCliUpdateRunResult
} from '#shared/agent-launch/installation/agent-cli-update'
import { compareAppVersions, isValidAppVersion } from '#shared/app-lifecycle/identity/app-version'
import { isTuiAgentEnabled } from '#shared/agent-launch/catalog/tui-agent-selection'
import { agentModelCatalogStore } from '../native-chat/agent-model-catalog/agent-model-catalog-store'
import {
  findOwnAgentCli,
  type AgentCliUpdateSettings,
  type OwnAgentCli
} from './agent-cli-own-install'
import { invalidateAgentCliReleaseCache } from './agent-cli-latest-release'
import { buildAgentCliCheck, type AgentCliCheck } from './agent-cli-channel-lag'
import {
  refreshModelRequirementsOnDemand,
  type AgentCliModelRequirementList
} from './agent-cli-model-requirements'
import { agentCliUpdateDefinition } from './agent-cli-update-agents'
import { latestReleaseFor, updatePlan } from './agent-cli-update-plan'
import {
  openCode,
  checkAgentsAfterActiveUpdates,
  checkThroughGate,
  updateThroughGate,
  type AgentCliUpdateCheckWaitOptions
} from './agent-cli-update-gate'
import { runAgentCliUpdater, type UpdaterRun } from './agent-cli-updater-process'
import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import { manualUpdateResult } from './agent-cli-updater-output'
import {
  agentCliUpdateCommand,
  agentCliUpdaterLaunch,
  resolveUpdaterProgram
} from './agent-cli-updater-environment'
import { cleanupNpmRunLogs, watchNpmRuns, type NpmRunLogs } from './agent-cli-npm-failure'
import { AGENT_CLI_UPDATES_AT_ONCE } from '#shared/agent-launch/installation/agent-cli-update-runs'
import { errorMessage } from '#shared/errors/error-message'
import { notifyAgentCliUpdateFinished } from './agent-cli-update-events'

export { onAgentCliUpdateFinished } from './agent-cli-update-events'

// Each update installs a whole CLI (often through npm); the host's own bound, since a desktop and phones
// each start up to AGENT_CLI_UPDATES_AT_ONCE.
const installers = new PrioritySemaphore(AGENT_CLI_UPDATES_AT_ONCE)

const checks = new Map<AgentCliUpdateAgent, Promise<AgentCliCheck>>()
type AutoUpdate = {
  local?: LocalBinding
  cli: OwnAgentCli
  targetVersion: string
  signal: AbortSignal
  valid: () => boolean
  onStart: () => void
  admit: (cli: OwnAgentCli, version: string) => Promise<boolean>
}
type Run = { manual?: AgentCliUpdateSettings; auto?: AutoUpdate; started: boolean }
const runs = new Map<AgentCliUpdateAgent, { run: Run; result: Promise<AgentCliUpdateRunResult> }>()
// Calls of checkAgentCliUpdates not yet answered, with the agents whose update ended while they were out.
const answering = new Set<{
  agents: readonly AgentCliUpdateAgent[]
  updated: Set<AgentCliUpdateAgent>
}>()

async function readAgentCliUpdate(
  agent: AgentCliUpdateAgent,
  settings: AgentCliUpdateSettings,
  list?: AgentCliModelRequirementList
): Promise<AgentCliCheck> {
  const cli = await findOwnAgentCli(agent, settings)
  if (!cli) {
    return null
  }
  let release = await cliRelease(agent, cli, false)
  if (release?.behind && agentCliUpdateDefinition(agent).updatesOutsideLauncher) {
    release = await cliRelease(agent, cli, true)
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
        command: agentCliUpdateCommand(cli, plan),
        runnable: plan.runnable,
        ...(!plan.runnable && plan.message ? { message: plan.message } : {}),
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
  options?: { refreshModelList?: boolean } & AgentCliUpdateCheckWaitOptions
): Promise<AgentCliUpdateCheckResult & { current: AgentCliUpdateAgent[] }> {
  const fence = captureAgentCliPolicy()
  const stopped = () =>
    options?.signal?.aborted === true ||
    fence !== captureAgentCliPolicy() ||
    effectiveAgentCliUpdateMode(settings, getActiveAgentCliPolicy()) === 'off'
  if (stopped()) {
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
    if (stopped()) {
      return { updates: [], current: [] }
    }
    list = refreshed.list
    if (refreshed.changed) {
      invalidateAgentCliReleaseCache()
      checks.clear()
    }
  }
  const call = { agents, updated: new Set<AgentCliUpdateAgent>() }
  answering.add(call)
  try {
    // Wait outside `checks` so desktops and newer phones never block behind a legacy phone's wait.
    const reads = await checkAgentsAfterActiveUpdates(
      agents,
      runs,
      (agent) => sharedCheck(agent, settings, list),
      call.updated,
      stopped,
      options
    )
    if (stopped()) {
      return { updates: [], current: [] }
    }
    const channelLags = reads.flatMap((read) => (read?.channelLag ? [read.channelLag] : []))
    // A read from before a running update can't say its CLI is current.
    const current = agents.flatMap((agent, index) => {
      const read = reads[index]
      return read?.current === true && !runs.has(agent) ? [{ agent, version: read.version }] : []
    })
    return {
      updates: reads.flatMap((read) => (read?.update ? [read.update] : [])),
      current: current.map(({ agent }) => agent),
      installed: Object.fromEntries(current.map(({ agent, version }) => [agent, version])),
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
  const initial = run.auto
  const local = initial?.local
  const current = () => run.auto === initial && !!initial?.valid()
  const version = await installedVersion(agent, cli, initial ? 'fresh' : false, local, current)
  if (run.auto && (!version || !isValidAppVersion(version))) {
    return { ok: false, output: "Couldn't verify update" }
  }
  // An unread version compares equal to every gate, so the agent's own update still runs.
  const plan = updatePlan(agent, cli, version ?? '')
  const command = agentCliUpdateCommand(cli, plan)
  if (!plan.runnable) {
    return { ok: false, output: plan.message ?? `Run this to update:\n${command}` }
  }
  // Where a manual update's npm runs log, for its failure to read what npm reported.
  const npm: NpmRunLogs = {}
  try {
    let result: UpdaterRun
    const release = await installers.acquire(() => (run.manual ? 0 : 1), run.auto?.signal)
    try {
      const { auto } = run
      const valid = () => !auto || (run.auto === auto && auto.valid() && !auto.signal.aborted)
      if (
        (local && auto !== initial) ||
        (auto && (!version || !valid() || !(await auto.admit(cli, version)))) ||
        (local && !(await local.current())) ||
        !valid()
      ) {
        return { ok: false, output: 'Update deferred' }
      }
      const launch = local ?? (await agentCliUpdaterLaunch(agent, cli))
      const program = plan.program
        ? await resolveUpdaterProgram(plan.program, launch.env)
        : launch.program
      result = await runAgentCliUpdater({
        valid,
        onStart: () => {
          run.started = true
          run.auto?.onStart()
        },
        program,
        args: local?.agent === 'opencode2' && auto ? ['upgrade', auto.targetVersion] : plan.args,
        cwd: homedir(),
        env: await watchNpmRuns(auto ? null : npm, agent, launch.env)
      })
    } catch (error) {
      return { ok: false, output: errorMessage(error), command }
    } finally {
      release()
      if (run.started) {
        forgetInstalledVersion(cli, openCode(agent))
        agentModelCatalogStore.expireLaunchScopes(
          (id) => id === agent || (openCode(agent) && openCode(id))
        )
      }
    }
    // The update may move the binary or leave its launcher untouched, so the CLI a new chat finds is read anew.
    const found = await findOwnAgentCli(agent, settings).catch(() => null)
    if (local && initial) {
      return await verifyLocal(local, cli, found, initial.targetVersion, result)
    }
    const updated = found ?? cli
    const after = await installedVersion(agent, updated, 'fresh')
    const target = run.auto?.targetVersion
    if (target) {
      if (!after || !isValidAppVersion(after) || compareAppVersions(after, target) < 0) {
        return { ok: false, output: "Couldn't verify update", command }
      }
      return { ok: true, version: after }
    }
    const latest = after ? await latestReleaseFor(agent, updated, after, true) : null
    if (
      agent === 'mistral-vibe' &&
      (!found || !after || !latest || !isValidAppVersion(after) || !isValidAppVersion(latest))
    ) {
      return {
        ok: false,
        output:
          result.stoppedBecause ??
          "Couldn't verify the installed Mistral Vibe version against the latest release.",
        command
      }
    }
    const answer = await manualUpdateResult(agent, updated, after, latest, result, command, npm)
    return answer.ok && after ? { ...answer, version: after } : answer
  } finally {
    await cleanupNpmRunLogs(npm)
  }
}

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
    // Later checks start their own read, and calls still out read this agent again.
    for (const key of openCode(agent) ? (['opencode', 'opencode2'] as const) : [agent]) {
      checks.delete(key)
      for (const call of answering) {
        if (call.agents.includes(key)) {
          call.updated.add(key)
        }
      }
    }
    if (!run.auto) {
      notifyAgentCliUpdateFinished(agent)
    }
  })
  runs.set(agent, { run, result })
  return result
}
