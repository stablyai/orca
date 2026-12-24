import {
  AGENT_SESSION_AGENTS_METHOD,
  decodeAgentSessionAgentsResult,
  type AgentSessionRegisteredAgent
} from '../../../../../shared/agent-session/agent-discovery/agent-session-registered-agents'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import {
  lastVerifiedRuntimeStatus,
  type RuntimeEnvironmentStatus
} from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { ensureLocalRuntimeCapabilities } from '../../hosts/capabilities/local-runtime-capabilities'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { runtimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-subscriptions'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { rememberCustomAcpAgentLabels } from '@/lib/agent-catalog/custom-acp-agent-labels'
import { createListenerSet } from '../../../../../shared/collections/listener-set'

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
/** A forced read waiting on an older one, which may predate the settings it must see. */
const queuedRereads = new Map<string, Promise<void>>()
/** Host runtimes whose last read failed, keyed like `inflight`: unlearned but not loading. */
const failed = new Set<string>()
const listeners = createListenerSet()
let version = 0

function publish(): void {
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
  const entry = entries.get(executionHostId)
  return entry && runtimeId !== undefined && entry.runtimeId === runtimeId
    ? entry.agents
    : undefined
}

/** Whether the given runtime's last agents read failed, as opposed to not having answered yet. */
export function hostStructuredAgentsReadFailed(
  executionHostId: string,
  runtimeId: string | null
): boolean {
  return failed.has(hostRuntimeKey(executionHostId, runtimeId))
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
  /** Ask again although this runtime answered: its settings changed which agents it defines. */
  reread = false
): Promise<void> {
  const host = parseExecutionHostId(executionHostId)
  const key = hostRuntimeKey(executionHostId, runtimeId)
  if (
    (host?.kind !== 'local' && host?.kind !== 'runtime') ||
    !hostCapabilities?.includes(STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY) ||
    // A failed read keeps the older list but is retried.
    (!reread && entries.get(executionHostId)?.runtimeId === runtimeId && !failed.has(key))
  ) {
    return Promise.resolve()
  }
  const pending = inflight.get(key)
  if (pending && reread) {
    const queued =
      queuedRereads.get(key) ??
      pending.then(() => {
        queuedRereads.delete(key)
        return loadHostStructuredAgents(executionHostId, hostCapabilities, runtimeId, true)
      })
    queuedRereads.set(key, queued)
    return queued
  }
  if (pending) {
    return pending
  }
  const read = callRuntimeRpc<unknown>(
    host.kind === 'local'
      ? { kind: 'local' }
      : { kind: 'environment', environmentId: host.environmentId },
    AGENT_SESSION_AGENTS_METHOD,
    {},
    runtimeId === null ? {} : { expectedEnvironmentRuntimeId: runtimeId }
  )
    .then((result) => {
      // An older runtime can answer after a replacement has populated this host's cache.
      if (
        host.kind === 'runtime' &&
        currentRuntimeId(executionHostId, readRuntimeStatuses()) !== runtimeId
      ) {
        return
      }
      const agents = decodeAgentSessionAgentsResult(result)
      if (!agents) {
        throw new Error('Invalid registered-agent response')
      }
      failed.delete(key)
      rememberCustomAcpAgentLabels(agents)
      entries.set(executionHostId, { runtimeId, agents })
      publish()
    })
    .catch((error: unknown) => {
      console.warn('[native-chat] could not read the host structured agents', error)
      failed.add(key)
      publish()
    })
    .finally(() => {
      inflight.delete(key)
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
  if (
    runtimeId === undefined ||
    (readHostStructuredAgentsForRuntime(executionHostId, runtimeId) &&
      !hostStructuredAgentsReadFailed(executionHostId, runtimeId))
  ) {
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
    removed = entries.delete(id) || removed
  }
  if (removed) {
    publish()
  }
}

/** Drops hosts no longer paired; a stale runtime is already ignored by the reader. */
export function retainHostStructuredAgents(executionHostIds: ReadonlySet<string>): void {
  forgetHostStructuredAgents([...entries.keys()].filter((id) => !executionHostIds.has(id)))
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
