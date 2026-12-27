import { BoundedMap } from '../../../shared/collections/bounded-map'
import type { CoalescedProbes } from '../../git/remotes/coalesced-probe'
import type { ProjectRefResolution } from './project-ref-parser'

// Kept apart from the project ref cache, which cannot reuse entries of WSL and connection repos.
export const sshProjectResolutions = new BoundedMap<
  string,
  { result: ProjectRefResolution; expiresAt: number }
>({ maxEntries: 512 })
export const sshProjectsInFlight: CoalescedProbes<ProjectRefResolution> = new Map()

export function clearSshProjectResolutions(): void {
  sshProjectResolutions.clear()
  sshProjectsInFlight.clear()
}
