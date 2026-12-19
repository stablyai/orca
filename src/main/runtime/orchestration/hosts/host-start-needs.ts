import type { WorkWeight } from '../../../../shared/orchestration/hosts/host-registry-contract'
import {
  WORK_PROFILES,
  workNeeds,
  type WorkNeeds,
  type WorkProfile
} from '../../../../shared/orchestration/hosts/host-resources-contract'
import { usageKind } from '../db/hosts/work-usage-store'
import { parseHostCapabilities } from '../../../../shared/orchestration/hosts/host-fleet-role-contract'
import type { StartSizeSource } from '../../../../shared/orchestration/worker-join/pool-on-demand-settings'

function positiveNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

function positiveInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined
}

/** RAM never estimated below this from history: a run seen idle is not a sizing. */
const MIN_OBSERVED_RAM_MIB = 512
/** Nor above this many times the profile's default: hosts report usage, and one must not make
 *  every start unplaceable. */
const MAX_OBSERVED_FACTOR = 4

/**
 * A start's weight and needs from its params: --weight (heavy unless light), --profile (agent when
 * neither is given, else by weight), --ram / --disk overrides and --needs capabilities. The params
 * schema already checked their ranges. With no --profile and no --ram, `observed` (what that agent
 * and profile used on this coordinator's hosts lately) sizes the RAM instead of the profile default.
 */
export function startNeeds(
  values: Record<string, unknown>,
  observed?: (kind: string) => number | null
): {
  weight: WorkWeight
  needs: WorkNeeds
  /** Which needs the start set itself or got from history (sizes an on-demand pod). */
  source: StartSizeSource
} {
  const weight: WorkWeight = values.weight === 'light' ? 'light' : 'heavy'
  const named = WORK_PROFILES.find((p) => p === values.profile)
  // A worker named no weight or profile is an agent run: its own estimate, not a build's.
  const profile = named ?? (values.weight === undefined ? 'agent' : undefined)
  const ramMib = positiveInt(values.ramMib)
  const agent = typeof values.agent === 'string' ? values.agent : null
  const seen =
    named === undefined && ramMib === undefined && observed
      ? observed(usageKind(agent, profile ?? weight))
      : null
  const diskMib = positiveInt(values.diskMib)
  const cpu = positiveNumber(values.cpu)
  return {
    weight,
    source: {
      ...(cpu !== undefined ? { cpu: 'explicit' as const } : {}),
      ...(ramMib !== undefined
        ? { ram: 'explicit' as const }
        : seen !== null
          ? { ram: 'observed' as const }
          : {}),
      ...(diskMib !== undefined ? { disk: 'explicit' as const } : {})
    },
    needs: workNeeds({
      weight,
      profile,
      ramMib,
      diskMib,
      cpu,
      ...(seen !== null ? { observedRamMib: clampObserved(seen, profile ?? weight) } : {}),
      capabilities: parseHostCapabilities(values.needs)
    })
  }
}

function clampObserved(ramMib: number, profile: WorkProfile): number {
  const ceiling = workNeeds({ weight: 'heavy', profile }).ramMib * MAX_OBSERVED_FACTOR
  return Math.min(ceiling, Math.max(MIN_OBSERVED_RAM_MIB, ramMib))
}
