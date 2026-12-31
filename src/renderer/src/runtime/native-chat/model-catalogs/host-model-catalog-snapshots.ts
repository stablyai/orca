import type { AgentSessionModelCatalogResult } from '#shared/agent-session/agent-session-wire'
import {
  selectHostModelCatalogSnapshot,
  withHostModelCatalogAnswer,
  type HostModelCatalogLaunch,
  type HostModelCatalogSnapshot
} from '#shared/agent-session/options/model-catalog/host-model-catalog-snapshot-rules'
import { createListenerSet } from '#shared/collections/listener-set'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { callStructuredAgentSession } from '../requests/structured-agent-session-call'
import { structuredAgentSessionHostKey } from '../host-capabilities/structured-agent-session-host-capability'

// Per host and agent; absence or an account-setting change drops them.
const snapshots = new Map<string, HostModelCatalogSnapshot>()
// Bumped when all of a host's answers are dropped, so a preload sent before then records nothing.
let nextGeneration = 1
const generations = new Map<string, number>()
const hostWideGenerations = new Map<string, number>()
const agentGenerations = new Map<string, number>()
const hostWideRefreshGenerations = new Map<string, number>()
const agentRefreshGenerations = new Map<string, number>()
type HostModelCatalogForgetOptions = {
  invalidateMenus?: boolean
  refreshChats?: boolean
  evictHost?: boolean
}
type HostModelCatalogForgottenListener = (
  hostKey: string,
  agents?: readonly string[],
  options?: HostModelCatalogForgetOptions
) => void
const forgottenListeners = new Set<HostModelCatalogForgottenListener>()
type HostModelCatalogListedListener = (hostKey: string, agent: string, worktree: string) => void
const listedListeners = new Set<HostModelCatalogListedListener>()
const changes = createListenerSet()
/** Called after any host's answer is recorded or dropped. */
export const subscribeHostModelCatalogSnapshots = changes.subscribe
// Bumped per host and agent by each chat's answer, so an older preload never replaces it.
const chatAnswers = new Map<string, number>()

function snapshotKey(hostKey: string, agent: string): string {
  return `${hostKey}\u0000${agent}`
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
  const hostKey = structuredAgentSessionHostKey(target)
  const key = snapshotKey(hostKey, agent)
  const previous = snapshots.get(key)
  const next = withHostModelCatalogAnswer(previous, worktree, catalog)
  if (worktree !== null && next !== previous && next?.byWorktree.has(worktree)) {
    chatAnswers.set(key, (chatAnswers.get(key) ?? 0) + 1)
  }
  if (next) {
    snapshots.set(key, next)
  } else {
    snapshots.delete(key)
  }
  if (
    worktree !== null &&
    catalog.origin !== 'unknown' &&
    catalog.models.length > 0 &&
    !catalog.unavailable &&
    !catalog.listingInProgress &&
    !catalog.waitExpired
  ) {
    // Before notify: closed pickers re-read during it, and a workspace's listed answer retires its older failure.
    for (const listener of Array.from(listedListeners)) {
      listener(hostKey, agent, worktree)
    }
  }
  // Even with the same lists: why an agent listed none is kept outside them.
  changes.notify()
}

/** Drop all or selected agents’ host answers when the account a new chat pins may change. */
export function forgetHostModelCatalogSnapshots(
  target: RuntimeClientTarget,
  agents?: readonly string[],
  options?: HostModelCatalogForgetOptions
): void {
  const hostKey = structuredAgentSessionHostKey(target)
  const prefix = `${hostKey}\u0000`
  if (!agents && options?.evictHost) {
    for (const map of [snapshots, chatAnswers, agentGenerations, agentRefreshGenerations]) {
      for (const key of map.keys()) {
        if (key.startsWith(prefix)) {
          map.delete(key)
        }
      }
    }
    generations.delete(hostKey)
    hostWideGenerations.delete(hostKey)
    hostWideRefreshGenerations.delete(hostKey)
    notifyForgottenListeners(hostKey, undefined, options)
    return
  }
  if (!agents) {
    generations.set(hostKey, nextGeneration++)
    hostWideGenerations.set(hostKey, (hostWideGenerations.get(hostKey) ?? 0) + 1)
    if (options?.refreshChats) {
      hostWideRefreshGenerations.set(hostKey, (hostWideRefreshGenerations.get(hostKey) ?? 0) + 1)
    }
  } else {
    for (const agent of agents) {
      const key = snapshotKey(hostKey, agent)
      agentGenerations.set(key, (agentGenerations.get(key) ?? 0) + 1)
      if (options?.refreshChats) {
        agentRefreshGenerations.set(key, (agentRefreshGenerations.get(key) ?? 0) + 1)
      }
    }
  }
  for (const key of snapshots.keys()) {
    const [keyHost, keyAgent] = key.split('\u0000')
    if (keyHost === hostKey && (!agents || agents.includes(keyAgent ?? ''))) {
      snapshots.delete(key)
    }
  }
  notifyForgottenListeners(hostKey, agents, options)
}

function notifyForgottenListeners(
  hostKey: string,
  agents?: readonly string[],
  options?: HostModelCatalogForgetOptions
): void {
  // Snapshot before dispatch so replacement reads subscribed during notification do not self-cancel.
  for (const listener of Array.from(forgottenListeners)) {
    if (forgottenListeners.has(listener)) {
      listener(hostKey, agents, options)
    }
  }
  changes.notify()
}

/** Changes only when this host's catalog for `agent` (or the whole host) is dropped. */
export function hostModelCatalogAgentGeneration(
  target: RuntimeClientTarget,
  agent: string
): number {
  const hostKey = structuredAgentSessionHostKey(target)
  return (
    (hostWideGenerations.get(hostKey) ?? 0) +
    (agentGenerations.get(snapshotKey(hostKey, agent)) ?? 0)
  )
}

/** Changes whenever a chat or picker records a listed workspace-scoped answer for this host and agent. */
export function hostModelCatalogAgentAnswerRevision(
  target: RuntimeClientTarget,
  agent: string
): number {
  return chatAnswers.get(snapshotKey(structuredAgentSessionHostKey(target), agent)) ?? 0
}

/** Changes only when this host's catalog for `agent` (or the whole host) was explicitly refreshed. */
export function hostModelCatalogRefreshGeneration(
  target: RuntimeClientTarget,
  agent: string
): number {
  const hostKey = structuredAgentSessionHostKey(target)
  return (
    (hostWideRefreshGenerations.get(hostKey) ?? 0) +
    (agentRefreshGenerations.get(snapshotKey(hostKey, agent)) ?? 0)
  )
}

/** Called when a workspace-scoped answer lists models, before subscribers re-read. */
export function subscribeHostModelCatalogListed(
  listener: HostModelCatalogListedListener
): () => void {
  listedListeners.add(listener)
  return () => listedListeners.delete(listener)
}

export function subscribeHostModelCatalogForgotten(
  listener: HostModelCatalogForgottenListener
): () => void {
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
  const generation = generations.get(hostKey) ?? nextGeneration++
  generations.set(hostKey, generation)
  await Promise.all(
    agents.map((agent) => {
      const key = snapshotKey(hostKey, agent)
      const answersAtSend = chatAnswers.get(key) ?? 0
      const dropsAtSend = agentGenerations.get(key) ?? 0
      return callStructuredAgentSession(target, 'agentSession.modelCatalog', { agent, ...options })
        .then((catalog) => {
          if (
            generations.get(hostKey) === generation &&
            (agentGenerations.get(key) ?? 0) === dropsAtSend &&
            (chatAnswers.get(key) ?? 0) === answersAtSend
          ) {
            recordHostModelCatalogSnapshot(target, agent, null, catalog)
          }
        })
        .catch(() => undefined)
    })
  )
}
