import type { DaemonEndpointIdentity } from '../daemon/protocol/daemon-hello-protocol'
import { DAEMON_SHUTDOWN_TIMEOUT_MS } from '../daemon/launch/daemon-shutdown-deadline'
import { waitForTargetProcessExit } from '../daemon/launch/daemon-process-exit-probe'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import {
  agentSessionRunPlacement,
  relayedPlacementRootExited,
  type AgentSessionRunPlacement
} from '#shared/agent-session/lifecycle/agent-session-run-placement'
import type { AgentSessionDeathEvidence } from '#shared/agent-session/lifecycle/leases/agent-session-death-evidence'
import type {
  AgentSessionProcessIdentity,
  AgentSessionRecord
} from '#shared/agent-session/lifecycle/agent-session-record'
import {
  agentSessionLeaseReleasedFrom,
  isProvenDeadProbe
} from '#shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import { probeAgentSessionProcessIdentity } from '../runtime/agent-session/ownership/agent-session-process-identity-probe'
import { readEchoedAgentSessionSpawnToken } from '../runtime/agent-session/ownership/agent-session-spawn-token-readback'
import { providerOwnerPidAbsent } from '../provider-process/provider-process-row-read'

/** Require the same death evidence for a relayed run's daemon or agent as for a lease owner. */
export async function provenGone(identity: AgentSessionProcessIdentity, readToken: boolean) {
  const probe = await probeAgentSessionProcessIdentity({
    identity,
    deps: readToken ? { readEchoedSpawnToken: readEchoedAgentSessionSpawnToken } : {}
  }).catch(() => null)
  return probe !== null && isProvenDeadProbe(probe)
}

/** One process's start-time-only exit proof: 2 s while in-flight/negative, 5 min once proven gone. */
const PROCESS_PROOF_FRESH_MS = 2_000
const PROCESS_PROOF_KEPT_MS = 5 * 60_000
const processProofs = new Map<string, { expiresAt: number; gone: Promise<boolean> }>()

const retiringDaemons = new Map<string, () => Promise<boolean>>()

// Retirement can answer before shutdown. Probe only if launch finds a matching legacy chat.
export function noteRetiringProviderRelayDaemon(source: DaemonEndpointIdentity): void {
  const instance = source.launchNonce
  const lifetime = DAEMON_SHUTDOWN_TIMEOUT_MS + 2_000
  const deadline = performance.now() + lifetime
  let pending: Promise<boolean> | undefined
  const wait = (): Promise<boolean> => {
    pending ??= waitForTargetProcessExit(source.pid, source, deadline - performance.now()).then(
      (exited) => {
        if (exited) {
          processProofs.delete(`daemon:${instance}`)
        }
        clearTimeout(timer)
        forget()
        return exited
      }
    )
    return pending
  }
  const forget = (): void => {
    if (retiringDaemons.get(instance) === wait) {
      retiringDaemons.delete(instance)
    }
  }
  const timer = setTimeout(forget, lifetime).unref()
  retiringDaemons.set(instance, wait)
}

export function retiringProviderRelayAtLaunch(
  record: AgentSessionRecord
): Promise<boolean> | undefined {
  if (!retiringDaemons.size) {
    return undefined
  }
  const evidence = record.lease.deathEvidence
  if (evidence?.kind !== 'exit-observed') {
    return undefined
  }
  const run = agentSessionRunPlacement(record)
  if (
    run?.kind !== 'relayed' ||
    run.rootExited ||
    run.workload ||
    run.outcomeLost ||
    evidence.ownerFence !== run.fence ||
    !agentSessionLeaseReleasedFrom(record.lease, run.fence)
  ) {
    return undefined
  }
  return retiringDaemons.get(run.daemon.instance)?.()
}

function pruneProcessProofs(now: number): void {
  processProofs.forEach((old, k) => now >= old.expiresAt && processProofs.delete(k))
}

export function processProvenGone(
  key: string,
  identity: AgentSessionProcessIdentity
): Promise<boolean> {
  if (identity.processStartTimeMs === null) {
    return provenGone(identity, false)
  }
  const now = Date.now()
  const cached = processProofs.get(key)
  if (cached && now < cached.expiresAt) {
    return cached.gone
  }
  const gone = provenGone(identity, false)
  pruneProcessProofs(now)
  processProofs.set(key, { expiresAt: now + PROCESS_PROOF_FRESH_MS, gone })
  void gone.then((isGone) => {
    if (!isGone) {
      return
    }
    const settledAt = Date.now()
    pruneProcessProofs(settledAt)
    processProofs.set(key, { expiresAt: settledAt + PROCESS_PROOF_KEPT_MS, gone })
  })
  return gone
}

/**
 * Agents outliving a dead daemon are probed four at a time in arrival order, at most one probe per
 * agent. At most 256 wait in the queue; past that a probe waits in the overflow, which moves into
 * the queue first as room frees, so every awaited run is reached however many there are. A
 * chat's interest and its waiters leave when its run is fenced off (close, deletion, new run) or
 * its last in-flight ask settles a decided run; an unneeded probe leaves its queue at once. Each
 * caller waits only its own deadline, then detaches. A proof that lands with no one waiting is kept
 * for the next ask.
 */
const AGENT_PROBES_RUNNING = 4
const AGENT_PROBES_QUEUED = 256
const AGENT_PROOF_KEPT_MS = 5 * 60_000
type AgentProbe = {
  key: string
  agent: AgentSessionProcessIdentity
  state: 'overflow' | 'queued' | 'running' | 'dropped'
  /** Chats whose current run needs this agent's answer. */
  chats: Set<string>
  /** Each caller still waiting, with its chat/currency check (null: an observe-only ask). */
  waiters: Map<(gone: boolean) => void, { chatKey: string; current: () => boolean } | null>
}
let agentProbesRunning = 0
/** Probes queued or running, by agent. The queue (at most 256) and the overflow behind it keep
 * arrival order; a probe leaves either the moment it's dropped, so neither holds dead entries. */
const agentProbes = new Map<string, AgentProbe>()
const queue = new Map<string, AgentProbe>()
const overflow = new Map<string, AgentProbe>()
/** Which probes each chat's run is interested in, so a fence reaches them at once. */
const probesByChat = new Map<string, Set<string>>()
/** Exits proven after their callers left, in proof order; read once, expired from the front. */
const agentExits = new Map<string, number>()

/** A waiting probe nobody waits on and no run needs leaves at once, wherever it waits. */
function dropIfUnneeded(probe: AgentProbe): void {
  if (probe.waiters.size > 0 || probe.chats.size > 0) {
    return
  }
  if (probe.state === 'overflow') {
    overflow.delete(probe.key)
  } else if (probe.state === 'queued') {
    queue.delete(probe.key)
    agentProbes.delete(probe.key)
  } else {
    return
  }
  probe.state = 'dropped'
}

function refillAgentProbeQueue(): void {
  for (const [key, probe] of overflow) {
    if (queue.size >= AGENT_PROBES_QUEUED) {
      return
    }
    overflow.delete(key)
    probe.state = 'queued'
    queue.set(key, probe)
    agentProbes.set(key, probe)
  }
}

function admitNextAgentProbe(): void {
  refillAgentProbeQueue()
  while (agentProbesRunning < AGENT_PROBES_RUNNING) {
    const next = queue.values().next()
    if (next.done) {
      return
    }
    const probe = next.value
    queue.delete(probe.key)
    probe.state = 'running'
    agentProbesRunning += 1
    void runAgentProbe(probe)
    refillAgentProbeQueue()
  }
}

async function runAgentProbe(probe: AgentProbe): Promise<void> {
  const gone = await provenGone(probe.agent, true)
  agentProbes.delete(probe.key)
  probe.state = 'dropped'
  agentProbesRunning -= 1
  for (const chatKey of probe.chats) {
    unindex(chatKey, probe.key)
  }
  if (gone && probe.waiters.size === 0 && probe.chats.size > 0) {
    keepAgentExit(probe.key)
  }
  for (const waiter of probe.waiters.keys()) {
    waiter(gone)
  }
  admitNextAgentProbe()
}

function unindex(chatKey: string, key: string): void {
  const keys = probesByChat.get(chatKey)
  keys?.delete(key)
  if (keys?.size === 0) {
    probesByChat.delete(chatKey)
  }
}

/** Cancels probes for `chatKey`; when `staleOnly`, only wakes waiters whose ask is no longer current. */
export function cancelProviderRelayExitProbes(chatKey: string, staleOnly = false): void {
  const keys = probesByChat.get(chatKey)
  if (!keys) {
    return
  }
  if (!staleOnly) {
    probesByChat.delete(chatKey)
  }
  for (const key of keys) {
    const probe = agentProbes.get(key) ?? overflow.get(key)
    if (!probe) {
      continue
    }
    let hasCurrentWaiter = false
    for (const [waiter, asker] of probe.waiters) {
      if (asker?.chatKey !== chatKey) {
        continue
      }
      if (!staleOnly || !asker.current()) {
        probe.waiters.delete(waiter)
        waiter(false)
      } else {
        hasCurrentWaiter = true
      }
    }
    if (!staleOnly || !hasCurrentWaiter) {
      probe.chats.delete(chatKey)
      if (staleOnly) {
        unindex(chatKey, key)
      }
    }
    dropIfUnneeded(probe)
  }
  admitNextAgentProbe()
}

function keepAgentExit(key: string): void {
  const now = Date.now()
  for (const [old, at] of agentExits) {
    if (now - at < AGENT_PROOF_KEPT_MS) {
      break
    }
    agentExits.delete(old)
  }
  agentExits.delete(key)
  agentExits.set(key, now)
}

function takeAgentExit(key: string): boolean {
  const at = agentExits.get(key)
  agentExits.delete(key)
  return at !== undefined && Date.now() - at < AGENT_PROOF_KEPT_MS
}

/**
 * `asker`: the run asking and whether its ask is still current, checked right before it registers
 * (null for an observe-only ask, which waits but holds no interest).
 */
export function agentProvenGone(
  asker: { chatKey: string; current: () => boolean } | null,
  agent: AgentSessionProcessIdentity,
  deadlineMs: number
): Promise<boolean> {
  if (asker && !asker.current()) {
    return Promise.resolve(false)
  }
  const key = `${agent.hostId}:${agent.pid}:${agent.processStartTimeMs}:${agent.spawnToken}`
  if (takeAgentExit(key)) {
    return Promise.resolve(true)
  }
  let probe = agentProbes.get(key) ?? overflow.get(key)
  if (!probe) {
    probe = { key, agent, state: 'overflow', chats: new Set(), waiters: new Map() }
    overflow.set(key, probe)
  }
  const chatKey = asker?.chatKey ?? null
  if (chatKey !== null) {
    probe.chats.add(chatKey)
    const keys = probesByChat.get(chatKey) ?? new Set<string>()
    keys.add(key)
    probesByChat.set(chatKey, keys)
  }
  const joined = probe
  return new Promise<boolean>((resolve) => {
    const waiter = (gone: boolean): void => {
      clearTimeout(timer)
      resolve(gone)
    }
    const timer = setTimeout(() => {
      joined.waiters.delete(waiter)
      dropIfUnneeded(joined)
      resolve(false)
    }, deadlineMs)
    timer.unref?.()
    joined.waiters.set(waiter, asker)
    admitNextAgentProbe()
  })
}

export async function processesProvenGone(
  record: {
    lease?: {
      ownerProcess: AgentSessionProcessIdentity | null
      deathEvidence?: AgentSessionDeathEvidence | null
    }
    ownerObservation?: {
      ownerProcess: AgentSessionProcessIdentity | null
      deathEvidence?: AgentSessionDeathEvidence | null
    }
  },
  asker: Parameters<typeof agentProvenGone>[0],
  placement: Extract<AgentSessionRunPlacement, { kind: 'relayed' }>,
  deadlineMs: number,
  requireTreeCloseProof: boolean,
  recoverOrphanedRelays?: () => Promise<boolean>
): Promise<'daemon-and-agent-gone' | 'agent-gone' | 'unproven'> {
  const { daemon, agent } = placement
  // A live daemon normally decides alone; without subtree-proof requirements, proving a pooled
  // shared server gone by pid+start time (or a root-exited non-pooled agent gone) is enough.
  const daemonGone = await processProvenGone(`daemon:${daemon.instance}`, {
    hostId: agent.hostId,
    pid: daemon.pid,
    processStartTimeMs: Math.round(daemon.startedAtMs),
    spawnToken: ''
  })
  if (
    !daemonGone &&
    (requireTreeCloseProof ||
      (!placement.workload && !relayedPlacementRootExited(record, placement)))
  ) {
    return 'unproven'
  }
  const deadlineAt = performance.now() + deadlineMs
  const serverKey = placement.workload
    ? `server:${agent.hostId}:${agent.pid}:${agent.processStartTimeMs ?? ''}`
    : null
  // Never probe spawnToken on a shared server: its env does not hold each chat's token.
  const probeAgent = (remainingMs: number): Promise<boolean> =>
    serverKey
      ? withTimeout(processProvenGone(serverKey, agent), remainingMs, false)
      : agentProvenGone(asker, agent, remainingMs)
  let gone = await probeAgent(deadlineMs)
  if (!gone && daemonGone && recoverOrphanedRelays && (!asker || asker.current())) {
    const priorServerProof = serverKey ? processProofs.get(serverKey) : undefined
    const swept = await withTimeout(
      recoverOrphanedRelays().catch(() => false),
      Math.max(0, deadlineAt - performance.now()),
      false
    )
    const pidAbsent =
      Number.isSafeInteger(agent.pid) && agent.pid >= 2 && providerOwnerPidAbsent(agent.pid)
    if ((swept || pidAbsent) && (!asker || asker.current())) {
      if (serverKey && priorServerProof && processProofs.get(serverKey) === priorServerProof) {
        processProofs.delete(serverKey)
      }
      gone = await probeAgent(Math.max(250, deadlineAt - performance.now()))
    }
  }
  return gone ? (daemonGone ? 'daemon-and-agent-gone' : 'agent-gone') : 'unproven'
}
