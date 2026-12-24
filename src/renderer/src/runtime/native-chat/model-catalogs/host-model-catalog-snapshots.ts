import type { AgentSessionModelCatalogResult } from '../../../../../shared/agent-session/agent-session-wire'
import {
  selectHostModelCatalogSnapshot,
  withHostModelCatalogAnswer,
  type HostModelCatalogLaunch,
  type HostModelCatalogSnapshot
} from '../../../../../shared/agent-session/options/model-catalog/host-model-catalog-snapshot-rules'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callStructuredAgentSession } from '../requests/structured-agent-session-call'
import { structuredAgentSessionHostKey } from '../host-capabilities/structured-agent-session-host-capability'

// Per host and agent; absence or an account-setting change drops them.
const snapshots = new Map<string, HostModelCatalogSnapshot>()
// Bumped per host (full forget) or per host+agent (selective forget) so stale preloads record nothing.
let nextGeneration = 0
const hostGenerations = new Map<string, number>()
const agentGenerations = new Map<string, number>()
const forgottenListeners = new Set<() => void>()
// Bumped per host and agent by each chat's answer, so an older preload never replaces it.
const chatAnswers = new Map<string, number>()

function snapshotKey(hostKey: string, agent: string): string {
  return `${hostKey}\u0000${agent}`
}

function readGeneration(hostKey: string, agent?: string): number {
  const host = hostGenerations.get(hostKey) ?? 0
  return agent ? Math.max(host, agentGenerations.get(snapshotKey(hostKey, agent)) ?? 0) : host
}

/** Undefined until host answers for this frame. */
export function readHostModelCatalogSnapshot(
  target: RuntimeClientTarget,
  agent: string,
  launch: HostModelCatalogLaunch
): AgentSessionModelCatalogResult | undefined {
  return selectHostModelCatalogSnapshot(
    snapshots.get(snapshotKey(structuredAgentSessionHostKey(target), agent)),
    launch
  )
}

/** Keeps a host answer for the account a new chat pins; `worktree` null for a session-less read. */
export function recordHostModelCatalogSnapshot(
  target: RuntimeClientTarget,
  agent: string,
  worktree: string | null,
  catalog: AgentSessionModelCatalogResult
): void {
  const key = snapshotKey(structuredAgentSessionHostKey(target), agent)
  const next = withHostModelCatalogAnswer(snapshots.get(key), worktree, catalog)
  if (worktree !== null && next !== snapshots.get(key) && next?.byWorktree.has(worktree)) {
    chatAnswers.set(key, (chatAnswers.get(key) ?? 0) + 1)
  }
  if (next) {
    snapshots.set(key, next)
  } else {
    snapshots.delete(key)
  }
}

/** Drop all or selected agents’ host answers when the account a new chat pins may change. */
export function forgetHostModelCatalogSnapshots(
  target: RuntimeClientTarget,
  agents?: readonly string[]
): void {
  if (agents && agents.length === 0) {
    return
  }
  const hostKey = structuredAgentSessionHostKey(target)
  const prefix = `${hostKey}\u0000`
  const next = ++nextGeneration
  if (agents) {
    agents.forEach((agent) => agentGenerations.set(snapshotKey(hostKey, agent), next))
  } else {
    hostGenerations.set(hostKey, next)
    agentGenerations.forEach((_, key) => key.startsWith(prefix) && agentGenerations.delete(key))
  }
  snapshots.forEach((_, key) => {
    if (key.startsWith(prefix) && (!agents || agents.includes(key.slice(prefix.length)))) {
      snapshots.delete(key)
    }
  })
  forgottenListeners.forEach((listener) => listener())
}

/** Changes whenever this host's (or agent's) answers are dropped, so a held answer can tell it is out of date. */
export function hostModelCatalogGeneration(target: RuntimeClientTarget, agent?: string): number {
  return readGeneration(structuredAgentSessionHostKey(target), agent)
}

export function subscribeHostModelCatalogForgotten(listener: () => void): () => void {
  forgottenListeners.add(listener)
  return () => forgottenListeners.delete(listener)
}

/** The agents a host has answered for, so a reconnect can read them again. */
export function hostModelCatalogSnapshotAgents(target: RuntimeClientTarget): string[] {
  const prefix = `${structuredAgentSessionHostKey(target)}\u0000`
  return [...snapshots.keys()]
    .filter((key) => key.startsWith(prefix))
    .map((key) => key.slice(prefix.length))
}

/** Preload account-level lists per agent; failed reads prove no absence. Send savedOnly only when host advertises it, avoiding unsaved CLI listing. */
export async function preloadHostModelCatalogSnapshots(
  target: RuntimeClientTarget,
  agents: readonly string[],
  options: { savedOnly?: true } = {}
): Promise<void> {
  const hostKey = structuredAgentSessionHostKey(target)
  await Promise.all(
    agents.map((agent) => {
      const key = snapshotKey(hostKey, agent)
      const generation = readGeneration(hostKey, agent)
      const answersAtSend = chatAnswers.get(key) ?? 0
      return callStructuredAgentSession<AgentSessionModelCatalogResult>(
        target,
        'agentSession.modelCatalog',
        { agent, ...options }
      )
        .then((catalog) => {
          if (
            readGeneration(hostKey, agent) === generation &&
            (chatAnswers.get(key) ?? 0) === answersAtSend
          ) {
            recordHostModelCatalogSnapshot(target, agent, null, catalog)
          }
        })
        .catch(() => undefined)
    })
  )
}

export function resetHostModelCatalogSnapshotsForTests(): void {
  snapshots.clear()
  hostGenerations.clear()
  agentGenerations.clear()
  nextGeneration = 0
  chatAnswers.clear()
}
