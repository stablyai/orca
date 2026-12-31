import { runCoalescedProbe, type CoalescedProbes } from '../../git/remotes/coalesced-probe'
import type { ProjectRefResolution } from './project-ref-parser'

const projectRefInFlight: CoalescedProbes<ProjectRefResolution> = new Map()

export function clearProjectRefProbes(): void {
  projectRefInFlight.clear()
}

export async function runProjectRefProbeOnce(
  cacheKey: string,
  createProbe: (ownsKey: () => boolean) => Promise<ProjectRefResolution>
): Promise<ProjectRefResolution> {
  // Retire wedged probes so later retries can discover recovered hosts.
  return runCoalescedProbe(projectRefInFlight, cacheKey, createProbe)
}
