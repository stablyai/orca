import type {
  AgentSessionExecutionClaim,
  AgentSessionOwnerBinding,
  AgentSessionSurfaceBinding
} from '../operations/agent-session-host-authority'

export type LiveAgentSessionOwner = AgentSessionOwnerBinding & { phase: 'live' }

export function cloneAgentSessionClaim(
  claim: AgentSessionExecutionClaim
): AgentSessionExecutionClaim {
  return {
    digestVersion: claim.digestVersion,
    keyId: claim.keyId,
    identityDigest: claim.identityDigest,
    worktreeScopeDigest: claim.worktreeScopeDigest,
    agent: claim.agent
  }
}

export function cloneAgentSessionSurface(
  surface: AgentSessionSurfaceBinding
): AgentSessionSurfaceBinding {
  return {
    worktreeId: surface.worktreeId,
    tabId: surface.tabId,
    leafId: surface.leafId,
    terminalHandle: surface.terminalHandle
  }
}

export function cloneAgentSessionOwnerBinding(
  owner: AgentSessionOwnerBinding
): AgentSessionOwnerBinding {
  return {
    claim: cloneAgentSessionClaim(owner.claim),
    generation: owner.generation,
    phase: owner.phase,
    ptyId: owner.ptyId,
    surface: cloneAgentSessionSurface(owner.surface)
  }
}

export function agentSessionClaimKey(claim: AgentSessionExecutionClaim): string {
  return `${claim.digestVersion}:${claim.keyId}:${claim.agent}:${claim.identityDigest}`
}

export function agentSessionClaimsEqual(
  left: AgentSessionExecutionClaim,
  right: AgentSessionExecutionClaim
): boolean {
  return (
    left.digestVersion === right.digestVersion &&
    left.keyId === right.keyId &&
    left.identityDigest === right.identityDigest &&
    left.agent === right.agent
  )
}

export function scopedAgentSessionClaimsEqual(
  left: AgentSessionExecutionClaim,
  right: AgentSessionExecutionClaim
): boolean {
  return (
    agentSessionClaimsEqual(left, right) && left.worktreeScopeDigest === right.worktreeScopeDigest
  )
}

export function agentSessionSurfacesEqual(
  left: AgentSessionSurfaceBinding,
  right: AgentSessionSurfaceBinding
): boolean {
  return (
    left.worktreeId === right.worktreeId &&
    left.tabId === right.tabId &&
    left.leafId === right.leafId &&
    left.terminalHandle === right.terminalHandle
  )
}

export function agentSessionOwnerBindingsEqual(
  left: AgentSessionOwnerBinding,
  right: AgentSessionOwnerBinding
): boolean {
  return (
    left.phase === 'live' &&
    right.phase === 'live' &&
    left.generation === right.generation &&
    left.ptyId === right.ptyId &&
    scopedAgentSessionClaimsEqual(left.claim, right.claim) &&
    agentSessionSurfacesEqual(left.surface, right.surface)
  )
}

function cloneAsLiveAgentSessionOwner(owner: AgentSessionOwnerBinding): LiveAgentSessionOwner {
  return {
    claim: cloneAgentSessionClaim(owner.claim),
    generation: owner.generation,
    phase: 'live',
    ptyId: owner.ptyId,
    surface: cloneAgentSessionSurface(owner.surface)
  }
}

export function cloneAgentSessionOwner(owner: LiveAgentSessionOwner): LiveAgentSessionOwner {
  return cloneAsLiveAgentSessionOwner(owner)
}

export function prepareRegisteredAgentSessionOwner(args: {
  owner: AgentSessionOwnerBinding
  existing?: LiveAgentSessionOwner
  reserved: boolean
  conflicted: boolean
}): LiveAgentSessionOwner | null {
  if (args.owner.phase !== 'live') {
    throw new Error('agent_session_ownership_unknown')
  }
  if (args.reserved || args.conflicted) {
    throw new Error('agent_session_conflict')
  }
  if (args.existing) {
    if (
      args.existing.generation !== args.owner.generation ||
      args.existing.ptyId !== args.owner.ptyId
    ) {
      throw new Error('agent_session_conflict')
    }
    if (!agentSessionOwnerBindingsEqual(args.existing, args.owner)) {
      throw new Error('agent_session_ownership_unknown')
    }
    return null
  }
  return cloneAsLiveAgentSessionOwner(args.owner)
}

export function buildClaimedAgentPtyOwnerIndex(
  live: ReadonlyMap<string, LiveAgentSessionOwner>,
  conflicts: ReadonlyMap<string, LiveAgentSessionOwner[]>
): Map<string, Set<string>> {
  const result = new Map<string, Set<string>>()
  const add = (key: string, owner: LiveAgentSessionOwner): void => {
    let keys = result.get(owner.ptyId)
    if (!keys) {
      keys = new Set<string>()
      result.set(owner.ptyId, keys)
    }
    keys.add(key)
  }
  for (const [key, owner] of live) {
    add(key, owner)
  }
  for (const [key, owners] of conflicts) {
    for (let i = 0; i < owners.length; i++) {
      add(key, owners[i]!)
    }
  }
  return result
}

function addUniqueEvidence(
  evidenceByKey: Map<string, LiveAgentSessionOwner[]>,
  owner: AgentSessionOwnerBinding
): void {
  const cloned = cloneAsLiveAgentSessionOwner(owner)
  const key = agentSessionClaimKey(cloned.claim)
  const evidence = evidenceByKey.get(key)
  if (!evidence) {
    evidenceByKey.set(key, [cloned])
    return
  }
  let alreadyPresent = false
  for (let i = 0; i < evidence.length; i++) {
    const candidate = evidence[i]!
    if (candidate.ptyId === cloned.ptyId && candidate.generation === cloned.generation) {
      if (!agentSessionOwnerBindingsEqual(candidate, cloned)) {
        throw new Error('agent_session_ownership_unknown')
      }
      alreadyPresent = true
    }
  }
  if (!alreadyPresent) {
    evidence.push(cloned)
  }
}

export function reconcileClaimedAgentPtyOwnerSnapshot(args: {
  live: ReadonlyMap<string, LiveAgentSessionOwner>
  conflicts: ReadonlyMap<string, LiveAgentSessionOwner[]>
  reservedKeys: ReadonlySet<string>
  incoming: readonly AgentSessionOwnerBinding[]
  isInAuthoritativeScope: (owner: AgentSessionOwnerBinding) => boolean
}): {
  live: Map<string, LiveAgentSessionOwner>
  conflicts: Map<string, LiveAgentSessionOwner[]>
} {
  const incomingByKey = new Map<string, LiveAgentSessionOwner[]>()
  for (let i = 0; i < args.incoming.length; i++) {
    const owner = args.incoming[i]!
    if (owner.phase !== 'live') {
      throw new Error('agent_session_ownership_unknown')
    }
    addUniqueEvidence(incomingByKey, owner)
  }

  const evidenceByKey = new Map<string, LiveAgentSessionOwner[]>()
  for (const owner of args.live.values()) {
    if (!args.isInAuthoritativeScope(owner)) {
      addUniqueEvidence(evidenceByKey, owner)
    }
  }
  for (const owners of args.conflicts.values()) {
    for (let i = 0; i < owners.length; i++) {
      const owner = owners[i]!
      if (!args.isInAuthoritativeScope(owner)) {
        addUniqueEvidence(evidenceByKey, owner)
      }
    }
  }
  for (const incoming of incomingByKey.values()) {
    for (let i = 0; i < incoming.length; i++) {
      addUniqueEvidence(evidenceByKey, incoming[i]!)
    }
  }

  const nextLive = new Map<string, LiveAgentSessionOwner>()
  const nextConflicts = new Map<string, LiveAgentSessionOwner[]>()
  const keys = new Set<string>()
  for (const key of args.live.keys()) {
    keys.add(key)
  }
  for (const key of args.conflicts.keys()) {
    keys.add(key)
  }
  for (const key of evidenceByKey.keys()) {
    keys.add(key)
  }
  for (const key of keys) {
    if (args.reservedKeys.has(key)) {
      const current = args.live.get(key)
      if (current) {
        nextLive.set(key, current)
      }
      const conflict = args.conflicts.get(key)
      if (conflict) {
        nextConflicts.set(key, conflict)
      }
      continue
    }
    const evidence = evidenceByKey.get(key)
    if (evidence) {
      if (evidence.length === 1) {
        nextLive.set(key, evidence[0]!)
      } else if (evidence.length > 1) {
        nextConflicts.set(key, evidence)
      }
    }
  }
  return { live: nextLive, conflicts: nextConflicts }
}
