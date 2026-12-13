import type { StoreApi } from 'zustand'
import { isManagedAuthBlocked } from '../../../../../shared/orca-profiles/orca-managed-auth-gate'
import { getOrcaCloudTeamCapabilities } from '../../../../../shared/orca-profiles/orca-cloud-team-policy'
import type { AppState } from '../../types'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  agentCliPolicy,
  needsAgentCliUpdateChoice
} from '../../../../../shared/updater/agent-cli-update-mode'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  AGENT_CLI_UPDATE_AGENTS,
  type AgentCliUpdateCheckResult,
  type AgentCliChannelLag,
  type AgentCliUpdate,
  type AgentCliUpdateAgent
} from '../../../../../shared/agent-launch/installation/agent-cli-update'
import {
  AGENT_CLI_UPDATE_CHECK_TIMEOUT_MS,
  agentCliUpdateRunsAfterCheck,
  sameAgentCliUpdates,
  type AgentCliUpdateRun,
  type AgentCliUpdateHost
} from '../../../../../shared/agent-launch/installation/agent-cli-update-runs'

export function requestAgentCliUpdates(
  target: RuntimeClientTarget,
  agents: readonly AgentCliUpdateAgent[],
  refreshModelList = false
) {
  return callRuntimeRpc<AgentCliUpdateCheckResult>(
    target,
    'agentCliUpdate.check',
    { agents, ...(refreshModelList ? { refreshModelList: true } : {}) },
    { timeoutMs: AGENT_CLI_UPDATE_CHECK_TIMEOUT_MS }
  )
}

export function isAgentCliPromptBlocked({ orcaProfileAuthStatus: auth }: AppState): boolean {
  return (
    agentCliPolicy(auth) !== 'member' ||
    isManagedAuthBlocked(auth) ||
    !!getOrcaCloudTeamCapabilities(auth) ||
    (auth?.state === 'connected' && !!(auth.cloud?.activeOrgId || auth.organizations?.length))
  )
}

function canCheckForPrompt(state: AppState): boolean {
  return (
    needsAgentCliUpdateChoice(state.settings) &&
    !state.agentCliUpdatePromptPending &&
    !isAgentCliPromptBlocked(state)
  )
}

// The first check must never publish offers to the sidebar, status bar or reminder toast.
export function createAgentCliUpdatePrompt(
  set: StoreApi<AppState>['setState'],
  get: StoreApi<AppState>['getState'],
  interval: number
) {
  let lastRun = -Infinity
  let inFlight: Promise<void> | undefined
  return {
    agentCliUpdatePromptPending: false,
    dismissAgentCliUpdatePrompt: () => set({ agentCliUpdatePromptPending: false }),
    checkAgentCliUpdatePrompt: (): Promise<void> => {
      const now = Date.now()
      if (!canCheckForPrompt(get()) || inFlight || now - lastRun < interval) {
        return inFlight ?? Promise.resolve()
      }
      lastRun = now
      inFlight = requestAgentCliUpdates({ kind: 'local' }, AGENT_CLI_UPDATE_AGENTS)
        .then(({ updates }) => {
          if (updates.length && canCheckForPrompt(get())) {
            set({ agentCliUpdatePromptPending: true })
          }
        })
        .catch((error: unknown) => console.warn('[agent-cli-update] check failed:', error))
        .finally(() => {
          inFlight = undefined
        })
      return inFlight
    }
  }
}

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
  updated: boolean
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
    updated: { ...host.updated, [agent]: true }
  }
}

export function applyAgentCliCheckAnswer(
  host: AgentCliUpdateHost,
  updates: readonly AgentCliUpdate[],
  channelLags: readonly AgentCliChannelLag[],
  atLatest: readonly AgentCliUpdateAgent[] | undefined,
  eligible: ReadonlySet<AgentCliUpdateAgent>,
  sentAt: number
): AgentCliUpdateHost {
  const nextUpdates = mergeByAgent(host.updates, updates, eligible)
  const nextLags = mergeByAgent(host.channelLags ?? [], channelLags, eligible)
  const eligibleAtLatest = atLatest?.filter((agent) => eligible.has(agent))
  const runs = agentCliUpdateRunsAfterCheck(host.runs, eligibleAtLatest, sentAt)
  const stale = host.updated !== undefined && nextUpdates.some((u) => host.updated?.[u.agent])
  if (
    runs === host.runs &&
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

/** '' is this computer; otherwise the paired server's environment id. */
export function agentCliUpdateHostKey(target: RuntimeClientTarget): string {
  return target.kind === 'local' ? '' : target.environmentId
}

export function agentCliUpdateHostTarget(key: string): RuntimeClientTarget {
  return key === '' ? { kind: 'local' } : { kind: 'environment', environmentId: key }
}
