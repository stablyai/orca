import {
  AGENT_SESSION_AGENTS_METHOD,
  decodeAgentSessionAgentsResult,
  type AgentSessionRegisteredAgent
} from '#shared/agent-session/agent-discovery/agent-session-registered-agents'
import type { AgentChatPermissionMode } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import type { CustomAcpAgentIcon } from '#shared/acp/custom-acp-agent-icon'
import {
  canonicalExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '#shared/execution-host/execution-host'
import { STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import {
  lastVerifiedRuntimeStatus,
  type RuntimeEnvironmentStatus
} from '#shared/remote-runtime/host-status/runtime-host-status'
import { ensureLocalRuntimeCapabilities } from '../../hosts/capabilities/local-runtime-capabilities'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { runtimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-subscriptions'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { createListenerSet } from '#shared/collections/listener-set'
import { syncRegisteredStructuredAgentLabels } from '#shared/agent-status/presentation/custom-agent-label-registry'

/** One registered-agent cache per execution host/runtime. Query only capable hosts; unknown/unsupported hosts offer built-ins. Runtime changes invalidate learned lists until that instance answers. */

type HostAgentsEntry = {
  /** The paired host's runtime id when it answered; null for the local runtime, which lives as
   *  long as this renderer's main process. */
  runtimeId: string | null
  agents: readonly AgentSessionRegisteredAgent[]
}

export type HostStructuredAgentsStatuses = ReadonlyMap<string, RuntimeEnvironmentStatus> | undefined

const entries = new Map<string, HostAgentsEntry>()
const inflight = new Map<string, Promise<void>>()
const latestRequestTokens = new Map<string, number>()
/** Host runtimes whose last read failed, keyed like `inflight`: unlearned but not loading. */
const failed = new Set<string>()
const listeners = createListenerSet()
let version = 0
let nextRequestToken = 0

function publish(): void {
  const registered: AgentSessionRegisteredAgent[] = []
  for (const entry of entries.values()) {
    for (const agent of entry.agents) {
      if (agent.displayName) {
        registered.push(agent)
      }
    }
  }
  syncRegisteredStructuredAgentLabels(registered)
  version += 1
  listeners.notify()
}

/** Changes whenever any host's list does; a React snapshot for `subscribeHostStructuredAgents`. */
export function hostStructuredAgentsVersion(): number {
  return version
}

/** The runtime instance a host's list must come from: null locally, undefined when unknown. */
function currentRuntimeId(
  executionHostId: string,
  statuses: HostStructuredAgentsStatuses
): string | null | undefined {
  const host = parseExecutionHostId(executionHostId)
  if (host?.kind === 'local') {
    return null
  }
  if (host?.kind !== 'runtime') {
    return undefined
  }
  return lastVerifiedRuntimeStatus(runtimeHostStatusEntry(statuses, host.environmentId))?.runtimeId
}

/** The agents a host's given runtime listed; undefined when that runtime has not answered. */
export function readHostStructuredAgentsForRuntime(
  executionHostId: string,
  runtimeId: string | null | undefined
): readonly AgentSessionRegisteredAgent[] | undefined {
  const canonicalHostId = canonicalExecutionHostId(executionHostId)
  if (!canonicalHostId) {
    return undefined
  }
  const entry = entries.get(canonicalHostId)
  return entry && runtimeId !== undefined && entry.runtimeId === runtimeId
    ? entry.agents
    : undefined
}

/** Whether the given runtime's last agents read failed, as opposed to not having answered yet. */
export function hostStructuredAgentsReadFailed(
  executionHostId: string,
  runtimeId: string | null
): boolean {
  const canonicalHostId = canonicalExecutionHostId(executionHostId)
  return canonicalHostId !== null && failed.has(hostRuntimeKey(canonicalHostId, runtimeId))
}

/** The agents this host listed, or undefined when none were learned from its current runtime. */
export function readHostStructuredAgents(
  executionHostId: string,
  statuses: HostStructuredAgentsStatuses
): readonly AgentSessionRegisteredAgent[] | undefined {
  return readHostStructuredAgentsForRuntime(
    executionHostId,
    currentRuntimeId(executionHostId, statuses)
  )
}

/** Asks a host for its agents unless its current runtime already answered. Never rejects: a
 *  failed read leaves the host unlearned, and the next status change asks again. */
export function loadHostStructuredAgents(
  executionHostId: string,
  hostCapabilities: readonly string[] | null | undefined,
  runtimeId: string | null,
  force = false
): Promise<void> {
  const host = parseExecutionHostId(executionHostId)
  const canonicalHostId = canonicalExecutionHostId(executionHostId)
  if (
    !canonicalHostId ||
    (host?.kind !== 'local' && host?.kind !== 'runtime') ||
    !hostCapabilities?.includes(STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY) ||
    (!force && entries.get(canonicalHostId)?.runtimeId === runtimeId)
  ) {
    return Promise.resolve()
  }
  const key = hostRuntimeKey(canonicalHostId, runtimeId)
  const pending = inflight.get(key)
  if (pending && !force) {
    return pending
  }
  const token = ++nextRequestToken
  latestRequestTokens.set(key, token)
  const read = callRuntimeRpc<unknown>(
    host.kind === 'local'
      ? { kind: 'local' }
      : { kind: 'environment', environmentId: host.environmentId },
    AGENT_SESSION_AGENTS_METHOD,
    {},
    runtimeId === null ? {} : { expectedEnvironmentRuntimeId: runtimeId }
  )
    .then((result) => {
      if (latestRequestTokens.get(key) !== token) {
        return
      }
      // An older runtime can answer after a replacement has populated this host's cache.
      if (
        host.kind === 'runtime' &&
        currentRuntimeId(canonicalHostId, readRuntimeStatuses()) !== runtimeId
      ) {
        return
      }
      const agents = decodeAgentSessionAgentsResult(result)
      if (!agents) {
        throw new Error('Invalid registered-agent response')
      }
      failed.delete(key)
      entries.set(canonicalHostId, { runtimeId, agents })
      publish()
    })
    .catch((error: unknown) => {
      if (latestRequestTokens.get(key) !== token) {
        return
      }
      console.warn('[native-chat] could not read the host structured agents', error)
      failed.add(key)
      publish()
    })
    .finally(() => {
      if (latestRequestTokens.get(key) === token) {
        inflight.delete(key)
      }
    })
  inflight.set(key, read)
  return read
}

/** Retry unlearned agents at launch: once-per-runtime startup reads can fail or precede capabilities and otherwise exclude that host for the whole session. */
export async function relearnHostStructuredAgents(
  executionHostId: string,
  hostCapabilities: readonly string[] | null | undefined,
  statuses: HostStructuredAgentsStatuses
): Promise<void> {
  const runtimeId = currentRuntimeId(executionHostId, statuses)
  if (runtimeId === undefined || readHostStructuredAgentsForRuntime(executionHostId, runtimeId)) {
    return
  }
  const capabilities =
    runtimeId === null && !hostCapabilities
      ? await ensureLocalRuntimeCapabilities()
      : hostCapabilities
  await loadHostStructuredAgents(executionHostId, capabilities, runtimeId)
}

/** Drops the agents learned from hosts that were unpaired; other hosts keep theirs. */
export function forgetHostStructuredAgents(executionHostIds: Iterable<string>): void {
  let removed = false
  for (const id of executionHostIds) {
    const canonical = canonicalExecutionHostId(id) ?? id
    removed = entries.delete(canonical) || removed
  }
  if (removed) {
    publish()
  }
}

/** Drops hosts no longer paired; a stale runtime is already ignored by the reader. */
export function retainHostStructuredAgents(executionHostIds: ReadonlySet<string>): void {
  const canonicalIds = new Set(
    [...executionHostIds].map((id) => canonicalExecutionHostId(id) ?? id)
  )
  forgetHostStructuredAgents([...entries.keys()].filter((id) => !canonicalIds.has(id)))
}

export async function refreshHostStructuredAgents(
  executionHostId: string,
  hostCapabilities: readonly string[] | null | undefined,
  runtimeId: string | null
): Promise<void> {
  const capabilities =
    runtimeId === null && !hostCapabilities
      ? await ensureLocalRuntimeCapabilities()
      : hostCapabilities
  await loadHostStructuredAgents(executionHostId, capabilities, runtimeId, true)
}

export function refreshLocalHostStructuredAgents(): Promise<void> {
  return refreshHostStructuredAgents(LOCAL_EXECUTION_HOST_ID, null, null)
}

function readRegisteredAgent(
  agent: string,
  executionHostId?: string,
  statuses?: HostStructuredAgentsStatuses
): AgentSessionRegisteredAgent | undefined {
  if (executionHostId !== undefined) {
    const canonical = canonicalExecutionHostId(executionHostId)
    if (!canonical) {
      return undefined
    }
    const scoped = readHostStructuredAgents(canonical, statuses ?? readRuntimeStatuses())
    if (scoped !== undefined) {
      return scoped.find((row) => row.agent === agent)
    }
    return undefined
  }
  for (const entry of entries.values()) {
    const found = entry.agents.find((row) => row.agent === agent)
    if (found) {
      return found
    }
  }
  return undefined
}

export function readRegisteredAgentDisplayName(
  agent: string,
  executionHostId?: string,
  statuses?: HostStructuredAgentsStatuses
): string | undefined {
  return readRegisteredAgent(agent, executionHostId, statuses)?.displayName
}

export function readRegisteredAgentIcon(
  agent: string,
  executionHostId?: string,
  statuses?: HostStructuredAgentsStatuses
): CustomAcpAgentIcon | null {
  const registered = readRegisteredAgent(agent, executionHostId, statuses)
  if (!registered?.iconUrl) {
    return null
  }
  return { url: registered.iconUrl, monochrome: registered.iconMonochrome === true }
}

export function readRegisteredAgentPermissionModes(
  agent: string,
  executionHostId?: string,
  statuses?: HostStructuredAgentsStatuses
): readonly AgentChatPermissionMode[] | undefined {
  return readRegisteredAgent(agent, executionHostId, statuses)?.permissionModes
}

export const subscribeHostStructuredAgents = listeners.subscribe

function hostRuntimeKey(executionHostId: string, runtimeId: string | null): string {
  return `${executionHostId}\u0000${runtimeId ?? ''}`
}

export function hostStructuredAgentsCatalogUnlearned(
  host: string,
  runtimeId: string | null | undefined,
  capabilities: readonly string[] | null | undefined
): boolean {
  return (
    runtimeId !== undefined &&
    capabilities?.includes(STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY) ===
      true &&
    !readHostStructuredAgentsForRuntime(host, runtimeId) &&
    !hostStructuredAgentsReadFailed(host, runtimeId)
  )
}
