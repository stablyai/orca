/** Orca stopped this chat's agent for inactivity: the chat and its worker stay, only the process is gone. */
export type AgentSessionRestedAt = {
  at: number
  /** The fence of the owner the rest stopped; its death evidence names the same fence. */
  ownerFence: number
  /** The fence the rest's release set; any later owner, from any build, moves it. */
  releasedFence: number
}

const isFenceValue = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

export function isAgentSessionRestedAt(value: unknown): value is AgentSessionRestedAt {
  return (
    typeof value === 'object' &&
    value !== null &&
    'at' in value &&
    'ownerFence' in value &&
    'releasedFence' in value &&
    isFenceValue(value.at) &&
    isFenceValue(value.ownerFence) &&
    isFenceValue(value.releasedFence)
  )
}

/** The facts a rest's validity reads, as the conversation view carries them. */
export type AgentSessionRestFacts = {
  restedAt?: AgentSessionRestedAt
  currentFence: number
  ownerObservation: {
    claimStatus: string
    deathEvidence: { ownerFence?: number } | null
  }
}

/** Never cleared: a rest holds only while its own release is the lease's latest change. A wake,
 *  a failed start, a crash or an owner from a build that does not know this field all move the
 *  fence or the evidence, so the chat then reads exactly as it did before rests were recorded. */
export function agentSessionRestValid(facts: AgentSessionRestFacts): boolean {
  const rest = facts.restedAt
  return (
    isAgentSessionRestedAt(rest) &&
    facts.ownerObservation.claimStatus === 'released' &&
    facts.currentFence === rest.releasedFence &&
    facts.ownerObservation.deathEvidence?.ownerFence === rest.ownerFence
  )
}

/** The same rule for a raw record, for readers that hold the record and not its view. */
export function agentSessionRecordRestValid(record: {
  restedAt?: AgentSessionRestedAt
  lease: {
    runtimeFence: number
    claimStatus: string
    deathEvidence: { ownerFence?: number } | null
  }
}): boolean {
  return agentSessionRestValid({
    restedAt: record.restedAt,
    currentFence: record.lease.runtimeFence,
    ownerObservation: record.lease
  })
}
