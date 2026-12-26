import { BoundedMap } from '../../../shared/collections/bounded-map'
import type { CoalescedProbes } from '../../git/remotes/coalesced-probe'
import type { ProjectRef } from './project-ref-parser'

export type SshProjectResolution = { project: ProjectRef | null; settled: boolean }

// Kept apart from the project ref cache, which cannot reuse entries of WSL and connection repos.
export const sshProjectResolutions = new BoundedMap<
  string,
  { result: SshProjectResolution; expiresAt: number }
>({ maxEntries: 512 })
export const sshProjectsInFlight: CoalescedProbes<SshProjectResolution> = new Map()

export function clearSshProjectResolutions(): void {
  sshProjectResolutions.clear()
  sshProjectsInFlight.clear()
}
