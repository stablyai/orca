import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  AGENT_CLI_UPDATE_AGENTS,
  type AgentCliChannelLag,
  type AgentCliUpdate,
  type AgentCliUpdateAgent,
  type AgentCliUpdateCheckResult
} from '../../../../../shared/agent-launch/installation/agent-cli-update'
import {
  agentCliInstalledAfter,
  agentCliUpdateRunsAfterCheck,
  sameAgentCliUpdates,
  type AgentCliUpdateRun,
  type AgentCliUpdateHost
} from '../../../../../shared/agent-launch/installation/agent-cli-update-runs'

export const FULL_CHECK_SCOPE = ''

export const agentCliCheckScopeKey = (
  agents: readonly AgentCliUpdateAgent[] | undefined,
  refresh: boolean
): string => `${agents ? [...new Set(agents)].sort().join(',') : ''}${refresh ? '|refresh' : ''}`

function mergeByAgent<T extends { agent: AgentCliUpdateAgent }>(
  existing: readonly T[],
  incoming: readonly T[],
  eligible: ReadonlySet<AgentCliUpdateAgent>
): T[] {
  const byAgent = new Map(existing.map((e) => [e.agent, e]))
  eligible.forEach((a) => byAgent.delete(a))
  incoming.forEach((e) => eligible.has(e.agent) && byAgent.set(e.agent, e))
  return AGENT_CLI_UPDATE_AGENTS.flatMap((a) => (byAgent.has(a) ? [byAgent.get(a)!] : []))
}

export function applyAgentCliRunAnswer(
  host: AgentCliUpdateHost,
  agent: AgentCliUpdateAgent,
  failed: AgentCliUpdateRun | null,
  updated: boolean,
  version?: string
): AgentCliUpdateHost {
  if (failed) {
    return { ...host, runs: { ...host.runs, [agent]: failed } }
  }
  const runs = { ...host.runs }
  delete runs[agent]
  if (!updated) {
    return { ...host, runs }
  }
  return {
    updates: host.updates.filter((update) => update.agent !== agent),
    ...(host.channelLags?.length ? { channelLags: host.channelLags } : {}),
    runs,
    updated: { ...host.updated, [agent]: true },
    installed: { ...host.installed, [agent]: version }
  }
}

export function applyAgentCliCheckAnswer(
  host: AgentCliUpdateHost,
  updates: readonly AgentCliUpdate[],
  channelLags: readonly AgentCliChannelLag[],
  { current: atLatest, installed: read }: Pick<AgentCliUpdateCheckResult, 'current' | 'installed'>,
  eligible: ReadonlySet<AgentCliUpdateAgent>,
  sentAt: number
): AgentCliUpdateHost {
  const nextUpdates = mergeByAgent(host.updates, updates, eligible)
  const nextLags = mergeByAgent(host.channelLags ?? [], channelLags, eligible)
  const eligibleAtLatest = atLatest?.filter((agent) => eligible.has(agent))
  const runs = agentCliUpdateRunsAfterCheck(host.runs, eligibleAtLatest, sentAt)
  const installed = agentCliInstalledAfter(host.installed, read, eligible)
  const stale = host.updated !== undefined && nextUpdates.some((u) => host.updated?.[u.agent])
  if (
    runs === host.runs &&
    installed === host.installed &&
    !stale &&
    sameAgentCliUpdates(host.updates, nextUpdates, host.channelLags, nextLags)
  ) {
    return host
  }
  const updated = host.updated ? { ...host.updated } : undefined
  if (updated) {
    nextUpdates.forEach((u) => delete updated[u.agent])
  }
  return {
    updates: nextUpdates,
    ...(nextLags.length > 0 ? { channelLags: nextLags } : {}),
    runs,
    ...(installed ? { installed } : {}),
    ...(updated && Object.keys(updated).length > 0 ? { updated } : {})
  }
}

export function setScopedEntry<K, V>(
  outer: Map<string, Map<K, V>>,
  hostKey: string,
  key: K,
  value: V
): void {
  const inner = outer.get(hostKey) ?? new Map<K, V>()
  outer.set(hostKey, inner)
  inner.set(key, value)
}

/** The scope asked within `interval` whose answer covers `scope`: itself, or a full check, which reads every agent. */
export function agentCliCheckScopeAskedWithin(
  askedAt: ReadonlyMap<string, number> | undefined,
  scope: string,
  interval: number
): string | null {
  const now = Date.now()
  return (
    [scope, FULL_CHECK_SCOPE].find(
      (asked) => now - (askedAt?.get(asked) ?? -Infinity) < interval
    ) ?? null
  )
}

/** '' is this computer, or a browser's one server; otherwise the paired server's environment id. */
export function agentCliUpdateHostKey(target: RuntimeClientTarget): string {
  return target.kind === 'local' || isPairedWebClientWindow() ? '' : target.environmentId
}

export function agentCliUpdateHostTarget(key: string): RuntimeClientTarget {
  return key === '' ? { kind: 'local' } : { kind: 'environment', environmentId: key }
}
