import type { Env } from './env'

export type ShardCounters = Record<string, number>

// One data point and one log line per shard per report. Never a token, a title, a body or a host.
export function reportCounters(env: Env, shard: string, counters: ShardCounters): void {
  if (Object.values(counters).every((value) => value === 0)) {
    return
  }
  for (const [name, value] of Object.entries(counters)) {
    if (value !== 0) {
      env.METRICS?.writeDataPoint({ indexes: [name], blobs: [name, shard], doubles: [value] })
    }
  }
  console.log(JSON.stringify({ event: 'orca_push_edge_counters', shard, ...counters }))
}
