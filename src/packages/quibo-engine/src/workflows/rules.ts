import {
  CLAIM_HEARTBEAT_MS,
  PINNED_OFFLINE_ESCALATION_MS,
  type Eligibility,
  type Machine,
  type RunnerRule
} from '../contracts'

export const MACHINE_OFFLINE_AFTER_MS = 3 * CLAIM_HEARTBEAT_MS

export type RunnerCandidate = Pick<
  Machine,
  'id' | 'name' | 'kind' | 'runAgents' | 'secretNames' | 'blockedReason'
> & { lastSeenAt: string | null }

export type RuleInput = {
  rule: RunnerRule
  requiredSecrets: string[]
  /** Machine a person allowed once for this ticket, if still unused. */
  allowedMachineId: string | null
  machine: RunnerCandidate
  machines: RunnerCandidate[]
  /** Offline clock for a pinned machine that never connected. */
  waitingSince: string
  now: Date
}

function permits(input: RuleInput, candidate: RunnerCandidate): boolean {
  const { rule } = input
  if (candidate.id === input.allowedMachineId) {
    return true
  }
  switch (rule.kind) {
    case 'local-only':
      return candidate.kind === 'computer'
    case 'cloud-only':
      return candidate.kind === 'cloud'
    case 'any':
      return true
    case 'machine':
      return candidate.id === rule.machineId
  }
}

function silentMs(lastSeenAt: string | null, now: Date): number {
  return lastSeenAt ? now.getTime() - Date.parse(lastSeenAt) : Number.POSITIVE_INFINITY
}

function missingSecrets(required: string[], candidate: RunnerCandidate): string[] {
  return required.filter((name) => !candidate.secretNames.includes(name))
}

const waiting = (reason: string): Eligibility => ({ kind: 'waiting', reason })
const needsOwner = (reason: string): Eligibility => ({ kind: 'needs-owner', reason })

export function decideEligibility(input: RuleInput): Eligibility {
  const { rule, machine, machines, requiredSecrets, now } = input

  if (rule.kind === 'machine' && !input.allowedMachineId) {
    const pinned = machines.find((candidate) => candidate.id === rule.machineId)
    if (!pinned) {
      return needsOwner('The pinned machine no longer exists')
    }
    const offlineMs = silentMs(pinned.lastSeenAt ?? input.waitingSince, now)
    if (offlineMs >= PINNED_OFFLINE_ESCALATION_MS) {
      return needsOwner(`Pinned machine ${pinned.name} has been offline for 30 minutes or more`)
    }
  }

  const allowed = machines.filter((candidate) => permits(input, candidate))
  if (
    allowed.length > 0 &&
    allowed.every((candidate) => missingSecrets(requiredSecrets, candidate).length > 0)
  ) {
    return needsOwner(`No allowed runner has every required secret: ${requiredSecrets.join(', ')}`)
  }

  if (!permits(input, machine)) {
    if (rule.kind === 'machine') {
      const pinned = machines.find((candidate) => candidate.id === rule.machineId)
      return waiting(`Runs only on ${pinned?.name ?? 'the pinned machine'}`)
    }
    return waiting(
      rule.kind === 'cloud-only' ? 'Runs only on cloud runners' : "Runs only on people's computers"
    )
  }
  if (!machine.runAgents) {
    return waiting(`Run agents is off on ${machine.name}`)
  }
  if (silentMs(machine.lastSeenAt, now) > MACHINE_OFFLINE_AFTER_MS) {
    return waiting(`${machine.name} is offline`)
  }
  if (machine.blockedReason) {
    return waiting(`${machine.name} is blocked: ${machine.blockedReason}`)
  }
  const missing = missingSecrets(requiredSecrets, machine)
  if (missing.length > 0) {
    return waiting(`${machine.name} is missing secrets: ${missing.join(', ')}`)
  }
  return { kind: 'eligible' }
}
