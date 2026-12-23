import {
  CLAIM_HEARTBEAT_MS,
  PINNED_OFFLINE_ESCALATION_MS,
  type Eligibility,
  type Machine,
  type RunnerRule
} from '../contracts'

export const MACHINE_OFFLINE_AFTER_MS = 3 * CLAIM_HEARTBEAT_MS

export const DEFAULT_RULE: RunnerRule = { kind: 'local-only' }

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

/** Why the ticket's rule keeps this runner off it, or null when it may run there. */
export function ruleRefusal(
  rule: RunnerRule,
  allowedMachineId: string | null,
  candidate: Pick<Machine, 'id' | 'kind'>,
  pinnedName?: string
): string | null {
  if (candidate.id === allowedMachineId) {
    return null
  }
  switch (rule.kind) {
    case 'local-only':
      return candidate.kind === 'computer' ? null : "Runs only on people's computers"
    case 'cloud-only':
      return candidate.kind === 'cloud' ? null : 'Runs only on cloud runners'
    case 'any':
      return null
    case 'machine':
      return candidate.id === rule.machineId
        ? null
        : `Runs only on ${pinnedName ?? 'the pinned machine'}`
  }
}

function silentMs(lastSeenAt: string | null, now: Date): number {
  return lastSeenAt ? now.getTime() - Date.parse(lastSeenAt) : Number.POSITIVE_INFINITY
}

function missingSecrets(required: string[], candidate: RunnerCandidate): string[] {
  return required.filter((name) => !candidate.secretNames.includes(name))
}

const waiting = (reason: string): Eligibility => ({ kind: 'waiting', reason })

export const runAgentsOff = ({ name }: { name: string }): string => `Run agents is off on ${name}`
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

  const allowed = machines.filter(
    (candidate) => ruleRefusal(rule, input.allowedMachineId, candidate) === null
  )
  if (
    allowed.length > 0 &&
    allowed.every((candidate) => missingSecrets(requiredSecrets, candidate).length > 0)
  ) {
    return needsOwner(`No allowed runner has every required secret: ${requiredSecrets.join(', ')}`)
  }

  const pinnedName =
    rule.kind === 'machine'
      ? machines.find((candidate) => candidate.id === rule.machineId)?.name
      : undefined
  const refusal = ruleRefusal(rule, input.allowedMachineId, machine, pinnedName)
  if (refusal) {
    return waiting(refusal)
  }
  if (!machine.runAgents) {
    return waiting(runAgentsOff(machine))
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
