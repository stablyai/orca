import {
  decodePersistedAgentSessionProviderHandleChain,
  encodePersistedAgentSessionProviderHandleChain,
  MAX_AGENT_SESSION_PROVIDER_HANDLE_LINKS,
  type AgentSessionProviderHandleLink,
  type PersistedAgentSessionProviderHandleLink,
  type StructuredAgentId
} from '../provider-handles/agent-session-provider-handle'
import {
  agentSessionProviderHandleRoot,
  isStructuredAgentId
} from '../provider-handles/agent-session-provider-handle-encoding'
import {
  isLegacyAgentSessionAccountHome,
  isAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../accounts/agent-session-account-home'

/** A historical conversation, never a chain used for resume. Keep one independent link per root. */
export type AgentSessionEarlierProviderHandleChain = {
  provider: StructuredAgentId
  accountHome: AgentSessionAccountHome
  handleChain: PersistedAgentSessionProviderHandleLink[]
}

export function earlierProviderHandleSnapshots(
  provider: StructuredAgentId,
  accountHome: AgentSessionAccountHome,
  chain: readonly AgentSessionProviderHandleLink[]
): AgentSessionEarlierProviderHandleChain[] {
  const roots = new Map<string, AgentSessionEarlierProviderHandleChain>()
  for (const link of chain) {
    const { linkId, handle, mintedAtFence, observedAt } = link
    const { transport, agent, nativeId } = handle
    const root = agentSessionProviderHandleRoot(handle)
    roots.delete(root)
    roots.set(root, {
      provider,
      accountHome,
      handleChain: encodePersistedAgentSessionProviderHandleChain([
        {
          linkId,
          handle: { transport, agent, nativeId },
          origin: 'adopted',
          mintedAtFence,
          observedAt
        }
      ])
    })
  }
  return [...roots.values()]
}

function snapshotKey(entry: AgentSessionEarlierProviderHandleChain): string {
  const home = entry.accountHome
  const accountKey = isLegacyAgentSessionAccountHome(home)
    ? ['legacy', home.variable, home.path]
    : home.locator.kind === 'managed'
      ? ['opencode', 'managed', home.locator.managedProfileId]
      : ['opencode', 'unmanaged']
  const link = decodePersistedAgentSessionProviderHandleChain(entry.handleChain)?.[0]
  return JSON.stringify([
    entry.provider,
    accountKey,
    link && agentSessionProviderHandleRoot(link.handle)
  ])
}

export function withoutEarlierProviderHandleSnapshots(
  earlier: readonly AgentSessionEarlierProviderHandleChain[],
  snapshots: readonly AgentSessionEarlierProviderHandleChain[]
): AgentSessionEarlierProviderHandleChain[] {
  const keys = new Set(snapshots.map(snapshotKey))
  return earlier.filter((entry) => !keys.has(snapshotKey(entry)))
}

export function appendEarlierProviderHandleSnapshots(
  earlier: readonly AgentSessionEarlierProviderHandleChain[],
  snapshots: readonly AgentSessionEarlierProviderHandleChain[]
): AgentSessionEarlierProviderHandleChain[] {
  return [...withoutEarlierProviderHandleSnapshots(earlier, snapshots), ...snapshots].slice(
    -MAX_AGENT_SESSION_PROVIDER_HANDLE_LINKS
  )
}

/** Drop only malformed optional entries (not the chat); compact older full chains as ownership data. */
export function decodeEarlierProviderHandleChains(
  value: unknown
): AgentSessionEarlierProviderHandleChain[] | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }
  const entries: readonly unknown[] = value
  const snapshots = new Map<string, AgentSessionEarlierProviderHandleChain>()
  for (const entry of entries) {
    if (
      typeof entry !== 'object' ||
      entry === null ||
      !('provider' in entry) ||
      !('accountHome' in entry) ||
      !('handleChain' in entry) ||
      !isStructuredAgentId(entry.provider) ||
      !isAgentSessionAccountHome(entry.accountHome)
    ) {
      continue
    }
    const chain = decodePersistedAgentSessionProviderHandleChain(entry.handleChain)
    if (!chain?.length || chain.at(-1)?.handle.agent !== entry.provider) {
      continue
    }
    for (const snapshot of earlierProviderHandleSnapshots(
      entry.provider,
      entry.accountHome,
      chain
    )) {
      const key = snapshotKey(snapshot)
      snapshots.delete(key)
      snapshots.set(key, snapshot)
    }
  }
  return snapshots.size
    ? [...snapshots.values()].slice(-MAX_AGENT_SESSION_PROVIDER_HANDLE_LINKS)
    : undefined
}
