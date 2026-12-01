import { compareAppVersions } from '../../shared/app-lifecycle/identity/app-version'
import type {
  AgentCliUpdate,
  AgentCliUpdateAgent
} from '../../shared/agent-launch/installation/agent-cli-update'
import {
  installedVersion,
  installKey,
  latestRelease,
  planCommand,
  updatePlan
} from './agent-cli-install-version'
import { blockedInstalls } from './agent-cli-install-lock'
import { readModelsNeedingCliUpdate } from './agent-cli-model-requirements'
import { agentCliUpdateDefinition } from './agent-cli-update-agents'
import type { OwnAgentCli } from './agent-cli-own-install'

// 'current': the CLI read at its latest release; null: no CLI of the user's own, or its versions unread.
export type AgentCliCheck = AgentCliUpdate | 'current' | null

async function readReleaseState(
  agent: AgentCliUpdateAgent,
  cli: OwnAgentCli,
  recheck: boolean
): Promise<{ version: string; latest: string } | 'current' | null> {
  const version = await installedVersion(agent, cli, recheck)
  // Which release line is latest can depend on the installed major.
  const latest = version ? await latestRelease(agent, cli, version) : null
  if (!version || !latest) {
    return null
  }
  return compareAppVersions(version, latest) < 0 ? { version, latest } : 'current'
}

export async function readAgentCliUpdate(
  agent: AgentCliUpdateAgent,
  cli: OwnAgentCli
): Promise<AgentCliCheck> {
  let release = await readReleaseState(agent, cli, false)
  // A launcher that runs a copy updated elsewhere only looks behind until its version is read again.
  if (release && release !== 'current' && agentCliUpdateDefinition(agent).updatesOutsideLauncher) {
    release = await readReleaseState(agent, cli, true)
  }
  const blocked = blockedInstalls.has(installKey(cli))
  if (release === null || release === 'current') {
    // An updater that may still be running leaves its outcome open, so the version it reached does
    // not settle the run a client lost the blocked reply of.
    return release === 'current' && blocked ? null : release
  }
  const { version, latest } = release
  const plan = updatePlan(agent, cli, version)
  const models = await readModelsNeedingCliUpdate(agent, version, latest)
  return {
    agent,
    installedVersion: version,
    latestVersion: latest,
    command: blocked ? '' : planCommand(cli, plan),
    runnable: plan.runnable && !blocked,
    ...(models.length > 0 ? { models } : {})
  }
}
