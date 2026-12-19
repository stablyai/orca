import { describe, expect, it } from 'vitest'
import { parseRuntimeHostSnapshot } from './runtime-host-resources'
import { deriveRunnerHealth } from './runner-health'

const GIB = 1024 ** 3

function reply(host: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return parseRuntimeHostSnapshot({ app: { cpu: 0, memory: 0 }, worktrees: [], host, ...extra })
}

describe('deriveRunnerHealth', () => {
  it('flags RAM past 80% of the 16 GB ceiling and low disk from a server reply', () => {
    const health = deriveRunnerHealth(
      reply(
        {
          totalMemory: 64 * GIB,
          availableMemory: 51 * GIB,
          disk: { freeBytes: 2 * GIB, totalBytes: 500 * GIB }
        },
        { daemonMemory: 1000 }
      )
    )
    expect(health.ram).toEqual({ usedBytes: 13 * GIB, ceilingBytes: 16 * GIB, high: true })
    expect(health.disk).toEqual({ freeBytes: 2 * GIB, low: true })
    expect(health.daemonMemoryBytes).toBe(1000)
  })

  it('reports unmeasured values as unknown instead of zero', () => {
    const health = deriveRunnerHealth(reply({ totalMemory: 16 * GIB, loadAverage1m: 0 }))
    expect(health).toMatchObject({
      cpuLoadPercent: null,
      ram: null,
      disk: null,
      daemonMemoryBytes: null
    })
  })
})
