import { parseHostResources } from '../../../../../shared/orchestration/hosts/host-resources-parse'
import type { HostResources } from '../../../../../shared/orchestration/hosts/host-resources-contract'

/** What the status bar shows for one host: the capacity its full status.get reports. */
export type HostUsageReading = {
  machineName: string | null
  resources: HostResources
}

/** Null for a host that reports no capacity (older or non-fleet servers): the segment hides. */
export function readHostUsage(status: unknown): HostUsageReading | null {
  if (typeof status !== 'object' || status === null) {
    return null
  }
  const record: Record<string, unknown> = { ...status }
  const resources = parseHostResources(record.hostResources)
  if (!resources) {
    return null
  }
  const name = record.machineName
  return { machineName: typeof name === 'string' && name.length > 0 ? name : null, resources }
}
