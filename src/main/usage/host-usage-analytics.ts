import { join } from 'node:path'
import type { UsageCall } from '#shared/backend/backend-service-contract'
import type { ProviderMeasurements, TurnMeasurementQuery } from './bot-requests/turn-measurements'

type HostUsageAnalytics = (call: UsageCall) => Promise<unknown>

type TurnQuery = Omit<TurnMeasurementQuery, 'daily' | 'sourceGeneration'>
type TurnReader = (method: 'usage:getTurnUsage', query: TurnQuery) => Promise<unknown>
let readTurns: TurnReader | null = null

let hostUsageAnalytics: HostUsageAnalytics | null = null
let hostUsageDataDir: (() => string) | null = null

/** Each host process has one usage service: the desktop's backend process or orcad's own. */
export function provideHostUsageAnalytics(
  analytics: HostUsageAnalytics,
  dataDir: () => string,
  turnReader: TurnReader
): void {
  hostUsageAnalytics = analytics
  hostUsageDataDir = dataDir
  readTurns = turnReader
}

/** Where this host's usage service keeps a provider's cache file; null before the service is provided. */
export function hostUsageCacheFile(fileName: string): string | null {
  return hostUsageDataDir ? join(hostUsageDataDir(), fileName) : null
}

/** Provider identities stay on this host. Renderer and paired clients receive only the report. */
export async function readHostTurnMeasurements(query: TurnQuery): Promise<ProviderMeasurements> {
  if (!readTurns) {
    throw new Error('Usage analytics are not available on this host.')
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the single privileged service method returns ProviderMeasurements.
  return (await readTurns('usage:getTurnUsage', query)) as ProviderMeasurements
}

export function invokeHostUsageAnalytics(call: UsageCall): Promise<unknown> {
  if (!hostUsageAnalytics) {
    return Promise.reject(new Error('Usage analytics are not available on this host.'))
  }
  return hostUsageAnalytics(call)
}
