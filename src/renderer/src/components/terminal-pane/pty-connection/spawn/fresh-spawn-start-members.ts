import type { PendingStartupCommand, FreshSpawnOptions } from '../startup/fresh-spawn-types'

export type FreshSpawnStart = {
  transportConnectInFlightSince: number | null
  startFreshSpawn: (
    startupOverride?: PendingStartupCommand | null,
    options?: FreshSpawnOptions
  ) => Promise<string | null>
}
