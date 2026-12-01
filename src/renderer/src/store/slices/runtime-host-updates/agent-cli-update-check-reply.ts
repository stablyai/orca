import {
  AGENT_CLI_UPDATE_AGENTS,
  isAgentCliUpdateAgent,
  type AgentCliUpdate,
  type AgentCliUpdateAgent
} from '../../../../../shared/agent-launch/installation/agent-cli-update'
import {
  agentCliUpdateRunsAfterCheck,
  sameAgentCliUpdates,
  type AgentCliUpdateHost,
  type AgentCliUpdateRun
} from '../../../../../shared/agent-launch/installation/agent-cli-update-runs'
import {
  compareAppVersions,
  isValidAppVersion
} from '../../../../../shared/app-lifecycle/identity/app-version'
import { legacyLostReplyRun } from './agent-cli-update-legacy-recovery'

type Runs = Partial<Record<AgentCliUpdateAgent, AgentCliUpdateRun>>

/** A host's check answer, keeping only well-formed entries. */
export type AgentCliUpdateCheckReply = {
  updates: AgentCliUpdate[]
  current: AgentCliUpdateAgent[]
  verifiedVersions: Partial<Record<AgentCliUpdateAgent, string>>
  /** The host's owner turned its checks off, so it read nothing. */
  disabled: boolean
}

/** What a check knew when it was sent; its answer only reconciles failures among these runs. */
export type AgentCliUpdateCheckSnapshot = {
  initialRuns: Runs
  /** Failed runs the host was asked to verify. */
  verify: readonly AgentCliUpdateAgent[]
  /** Failures this check may reconcile: `verify`, or a lost reply on a host that cannot verify. */
  reconciles: readonly AgentCliUpdateAgent[]
  verifies: boolean
  sentAt: number
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

const isVersion = (value: unknown): value is string =>
  typeof value === 'string' && isValidAppVersion(value)

const isAgent = (value: unknown): value is AgentCliUpdateAgent =>
  typeof value === 'string' && isAgentCliUpdateAgent(value)

function isAgentCliUpdate(value: unknown): value is AgentCliUpdate {
  return (
    isRecord(value) &&
    isAgent(value.agent) &&
    isVersion(value.installedVersion) &&
    isVersion(value.latestVersion) &&
    typeof value.command === 'string' &&
    typeof value.runnable === 'boolean' &&
    (value.models === undefined || Array.isArray(value.models))
  )
}

/** Null when the answer is not a check result at all, so the next ask is not held off. */
export function readAgentCliUpdateCheckReply(value: unknown): AgentCliUpdateCheckReply | null {
  if (!isRecord(value) || !Array.isArray(value.updates)) {
    return null
  }
  const verifiedVersions: Partial<Record<AgentCliUpdateAgent, string>> = {}
  if (isRecord(value.verifiedVersions)) {
    for (const [agent, version] of Object.entries(value.verifiedVersions)) {
      if (isAgent(agent) && isVersion(version)) {
        verifiedVersions[agent] = version
      }
    }
  }
  return {
    updates: value.updates.filter(isAgentCliUpdate),
    current: Array.isArray(value.current) ? value.current.filter(isAgent) : [],
    verifiedVersions,
    disabled: value.disabled === true
  }
}

/** The host after a check's answer; the same object when nothing changed. */
export function reconcileAgentCliUpdateCheck(
  host: AgentCliUpdateHost,
  check: AgentCliUpdateCheckSnapshot,
  reply: AgentCliUpdateCheckReply,
  now: number
): AgentCliUpdateHost {
  const { initialRuns, verify, reconciles, verifies, sentAt } = check
  // A host with checks off read nothing: its offers go, and every run stays as it was.
  const {
    updates,
    current: atLatest,
    verifiedVersions
  } = reply.disabled ? { updates: [], current: [], verifiedVersions: {} } : reply
  // A failure from before this check is settled when the host read that CLI at its latest
  // release; a run that changed while the check was out is not this answer's to settle. A
  // verified version for the same CLI settles it below instead.
  const settled = agentCliUpdateRunsAfterCheck(
    host.runs,
    atLatest.filter(
      (agent) =>
        host.runs[agent] === initialRuns[agent] &&
        !(verify.includes(agent) && verifiedVersions[agent])
    ),
    sentAt
  )
  const runs = { ...settled }
  let changed = settled !== host.runs
  const verified: AgentCliUpdateAgent[] = []
  for (const agent of verify) {
    const run = runs[agent]
    const version = verifiedVersions[agent]
    if (
      run === initialRuns[agent] &&
      run?.phase === 'failed' &&
      isVersion(run.targetVersion) &&
      version
    ) {
      if (compareAppVersions(version, run.targetVersion) >= 0) {
        runs[agent] = { phase: 'verified', attempt: run.attempt, version }
        verified.push(agent)
        changed = true
      } else if (run.unknown || run.blocked) {
        runs[agent] = {
          phase: 'failed',
          attempt: run.attempt,
          targetVersion: run.targetVersion,
          finishedAt: now,
          output: `Installed version is ${version}. Expected ${run.targetVersion} or newer.`
        }
        changed = true
      }
    }
  }
  // A user's Check is the only way out of a lost reply on a host that cannot verify.
  if (!verifies && !reply.disabled) {
    for (const agent of reconciles) {
      const run = runs[agent]
      if (run === initialRuns[agent] && run?.phase === 'failed') {
        const next = legacyLostReplyRun(
          run,
          updates.find((update) => update.agent === agent),
          atLatest.includes(agent),
          now
        )
        if (next !== run) {
          runs[agent] = next
          changed = true
        }
      }
    }
  }
  // A response already on the wire must not undo an intervening run.
  const stale = new Set(
    AGENT_CLI_UPDATE_AGENTS.filter((agent) => host.runs[agent] !== initialRuns[agent])
  )
  const reconciled = stale.size
    ? [
        ...updates.filter((update) => !stale.has(update.agent)),
        ...host.updates.filter((update) => stale.has(update.agent))
      ]
    : updates
  const currentUpdates = reconciled.filter((update) => {
    const run = runs[update.agent]
    return (
      run?.phase !== 'verified' ||
      !isVersion(run.version) ||
      compareAppVersions(update.latestVersion, run.version) > 0
    )
  })
  // A verified Check is this session's success too, which the outdated notice reads; an agent
  // offered again is behind once more, so its earlier success no longer stands.
  let updated = host.updated
  const next = { ...host.updated }
  for (const agent of verified) {
    next[agent] = true
  }
  for (const update of currentUpdates) {
    delete next[update.agent]
  }
  if (AGENT_CLI_UPDATE_AGENTS.some((agent) => !next[agent] !== !host.updated?.[agent])) {
    updated = Object.keys(next).length > 0 ? next : undefined
    changed = true
  }
  return !changed && sameAgentCliUpdates(host.updates, currentUpdates)
    ? host
    : { updates: currentUpdates, runs, ...(updated ? { updated } : {}) }
}
