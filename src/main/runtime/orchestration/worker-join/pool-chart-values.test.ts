import { describe, expect, it } from 'vitest'
import type { JoinablePool } from '../../../../shared/orchestration/worker-join/worker-join-contract'
import type { PoolChartValues } from '../../../../shared/orchestration/worker-join/pool-manager-contract'
import { poolChartOwnSettings } from './pool-chart-values'
import { poolChartDrift, renderPoolUpgradeCommand } from './pool-upgrade-command'

const IMAGE = `registry.example.com/orca/worker@sha256:${'b'.repeat(64)}`
const pool: JoinablePool = {
  name: 'k8s',
  maxMembers: 5,
  memberMaxWorkers: null,
  accepts: ['light', 'heavy'],
  labels: {},
  trust: 'restricted',
  size: { cpu: 2, memoryMib: 4096, ephemeralMib: 10240 },
  image: IMAGE,
  namespace: 'workers',
  persistentStorage: true,
  storageClass: null,
  storageGib: 40,
  volumeOnRetire: 'delete',
  mode: 'on-demand',
  createdAt: '2026-12-01T00:00:00.000Z'
}
const running: PoolChartValues = {
  image: IMAGE,
  chartVersion: '1.0.0',
  namespace: 'workers',
  persistence: true,
  volumeRetire: 'reuse',
  storageClass: null,
  storageGib: 40,
  managerCpu: 0.1,
  managerMemoryMib: 256,
  networkPolicy: true
}

describe('persistence.onRetire', () => {
  it('sets the chart value and upgrades a manager running another one', () => {
    expect(poolChartOwnSettings(pool)).toContainEqual([['persistence', 'onRetire'], 'delete'])
    expect(poolChartDrift(pool, running)).toEqual(['persistence.onRetire'])
    const command = renderPoolUpgradeCommand(
      pool,
      { ref: 'oci://registry.example.com/orca/worker-pool', version: '1.0.0', source: 'setting' },
      poolChartDrift(pool, running)
    )
    expect(command).toContain('persistence.onRetire=delete')
  })
})
