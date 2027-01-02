import { useCallback, useEffect, useRef, useState } from 'react'
import { rememberRegisteredAgentMarks } from '../../../agents/registered-agent-marks'
import {
  AGENT_SESSION_AGENTS_METHOD,
  decodeAgentSessionAgentsResult,
  type AgentSessionRegisteredAgent
} from '#shared/agent-session/agent-discovery/agent-session-registered-agents'
import { syncRegisteredStructuredAgentLabels } from '#shared/agent-status/presentation/custom-agent-label-registry'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'

const AGENTS_READ_RETRIES_MS = [2_000, 8_000, 30_000]

// Every computer's agents, kept while it is away. Two computers can share an ID: the last one read names it.
const agentNames = new Map<string, { agent: string; displayName?: string }>()

function rememberAgentNames(
  rows: AgentSessionRegisteredAgent[] | null
): AgentSessionRegisteredAgent[] | null {
  if (rows) {
    rows.forEach(({ agent, displayName }) => agentNames.set(agent, { agent, displayName }))
    syncRegisteredStructuredAgentLabels([...agentNames.values()])
  }
  return rows
}

/** The host's registered agents, or null when the read failed or was not an agent list. */
export function readMobileRegisteredAgents(
  client: RpcClient
): Promise<AgentSessionRegisteredAgent[] | null> {
  const read = client
    .sendRequest(AGENT_SESSION_AGENTS_METHOD, {})
    .then((response) => (response.ok ? decodeAgentSessionAgentsResult(response.result) : null))
    .then(rememberAgentNames)
    .catch(() => null)
  void read.then(rememberRegisteredAgentMarks)
  return read
}

/** One stretch of discovery: a client, its generation, and one supported, unlearned spell. Its
 *  reads, failures and retry timer die with it, so a new stretch starts with every retry. */
type Discovery = {
  client: RpcClient | null
  generation: number | undefined
  wanted: boolean
  id: number
  count: number
  failures: number
}

/** The host's agents, read once per connection while `offered` (the host serves what the caller needs them for). */
export function useMobileRegisteredAgent(
  client: RpcClient | null,
  offered: boolean,
  agent: string | null
): AgentSessionRegisteredAgent | undefined {
  return useMobileRegisteredAgents(client, offered)?.find((row) => row.agent === agent)
}

/** Every agent the host can run as a chat; undefined until this connection's read answers. */
export function useMobileRegisteredAgents(
  client: RpcClient | null,
  offered: boolean
): readonly AgentSessionRegisteredAgent[] | undefined {
  return useMobileRegisteredAgentsState(client, offered).rows
}

/** Registered agents read state with exhaustion flag and manual retry. */
export function useMobileRegisteredAgentsState(
  client: RpcClient | null,
  offered: boolean,
  options?: { refreshOnReopen?: boolean }
): {
  rows: readonly AgentSessionRegisteredAgent[] | undefined
  failed: boolean
  retry: () => void
} {
  const [agents, setAgents] = useState<{
    client: RpcClient
    generation: number | undefined
    rows: readonly AgentSessionRegisteredAgent[]
  } | null>(null)
  const generation = client?.getGeneration?.()
  const learned = agents?.client === client && agents?.generation === generation
  const wanted = !!client && offered && !learned
  const refreshOnReopen = options?.refreshOnReopen === true
  const wasOfferedRef = useRef(offered)
  useEffect(() => {
    const reopened = offered && !wasOfferedRef.current
    wasOfferedRef.current = offered
    if (!refreshOnReopen || !reopened || !client || !learned) {
      return
    }
    let cancelled = false
    void readMobileRegisteredAgents(client).then((rows) => {
      if (!cancelled && rows) {
        setAgents({ client, generation, rows })
      }
    })
    return () => {
      cancelled = true
    }
  }, [client, generation, learned, offered, refreshOnReopen])
  const [stored, setDiscovery] = useState<Discovery>({
    client,
    generation,
    wanted,
    id: 0,
    count: 0,
    failures: 0
  })
  let discovery = stored
  if (stored.client !== client || stored.generation !== generation || stored.wanted !== wanted) {
    // A new stretch, false ones included, so resuming never reuses an earlier budget.
    discovery = { client, generation, wanted, id: stored.id + 1, count: 0, failures: 0 }
    setDiscovery(discovery)
  }
  const { id } = discovery
  // Updates from an earlier stretch's read, timer or listener change nothing.
  const update = useCallback(
    (next: (current: Discovery) => Pick<Discovery, 'count' | 'failures'>) =>
      setDiscovery((current) => (current.id === id ? { ...current, ...next(current) } : current)),
    [id]
  )
  useEffect(() => {
    if (!client || !wanted) {
      return
    }
    let cancelled = false
    void readMobileRegisteredAgents(client).then((rows) => {
      if (cancelled) {
        return
      }
      if (rows) {
        setAgents({ client, generation, rows })
      } else {
        update((current) => ({ count: current.count, failures: current.failures + 1 }))
      }
    })
    return () => {
      cancelled = true
    }
  }, [client, generation, wanted, update, discovery.count])
  // The action stays disabled while unread: a few spaced retries, then the next reconnect.
  const retryMs = wanted ? AGENTS_READ_RETRIES_MS[discovery.failures - 1] : undefined
  useEffect(() => {
    if (retryMs === undefined) {
      return
    }
    const timer = setTimeout(
      () => update((current) => ({ count: current.count + 1, failures: current.failures })),
      retryMs
    )
    return () => clearTimeout(timer)
    // One timer per failure of this stretch; a retry's own read must not arm another.
  }, [update, retryMs, discovery.failures])
  useEffect(() => {
    if (!client || !wanted) {
      return
    }
    return client.onStateChange((state) => {
      if (state === 'connected') {
        update((current) => ({ count: current.count + 1, failures: 0 }))
      }
    })
  }, [client, wanted, update])
  const retry = useCallback(
    () => update((current) => ({ count: current.count + 1, failures: 0 })),
    [update]
  )
  return {
    rows: learned ? agents.rows : undefined,
    failed: wanted && discovery.failures > AGENTS_READ_RETRIES_MS.length,
    retry
  }
}
