import { describe, expect, it } from 'vitest'
import type { JoinablePool } from '../../../../shared/orchestration/worker-join/worker-join-contract'
import { JoinablePoolInputSchema } from '../../../../shared/orchestration/worker-join/worker-join-params'
import { mergedPoolEdit } from './joinable-pool-edit'

const HEAVY = { cpu: 8, memoryMib: 16384, ephemeralMib: 51200 }
const stored: JoinablePool = {
  name: 'k8s',
  maxMembers: 5,
  memberMaxWorkers: null,
  accepts: ['light', 'heavy'],
  labels: {},
  trust: 'restricted',
  size: { cpu: 2, memoryMib: 4096, ephemeralMib: 10240 },
  image: `registry.example.com/orca/worker@sha256:${'d'.repeat(64)}`,
  namespace: 'workers',
  persistentStorage: true,
  storageClass: null,
  storageGib: 40,
  volumeOnRetire: 'delete',
  mode: 'on-demand',
  onDemand: {
    minIdle: 1,
    maxPods: 5,
    maxSize: null,
    heavySize: HEAVY,
    totalCpu: null,
    totalMemoryMib: null,
    idleTimeoutMinutes: 30
  },
  createdAt: '2026-12-01T00:00:00.000Z'
}

describe('mergedPoolEdit', () => {
  it('keeps the heavy size and volume on retire an older client does not send', () => {
    const { createdAt: _createdAt, volumeOnRetire: _volume, ...older } = stored
    const { heavySize: _heavy, ...olderOnDemand } = stored.onDemand!
    // As the coordinator receives it: through the edit's schema.
    const edit = JoinablePoolInputSchema.parse({
      ...older,
      onDemand: { ...olderOnDemand, maxPods: 8 }
    })
    const merged = mergedPoolEdit(stored, edit)
    expect(merged.volumeOnRetire).toBe('delete')
    expect(merged.onDemand).toEqual({ ...stored.onDemand, maxPods: 8 })
  })
})
