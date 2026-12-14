import { describe, expect, it } from 'vitest'
import type { PoolManagerSyncResult } from '../../../../../shared/orchestration/worker-join/pool-manager-contract'
import type { PoolPodMember } from '../../../../../shared/orchestration/worker-join/pool-pod-plan'
import { ownerRemovedVolumes, reusableVolumes, volumesToDelete } from './pool-plan-effects'

const SIZE = { cpu: 2, memoryMib: 4096, ephemeralMib: 0 }
const parked: PoolPodMember = {
  connected: false,
  disconnectedSinceMs: 0,
  busy: false,
  agents: 0,
  keptOpenSinceMs: null
}

describe('onRetire: reuse', () => {
  it('binds every free kept claim, a removed member’s too, and deletes none of them', () => {
    const result: PoolManagerSyncResult = {
      pods: [
        {
          name: 'build-box-1',
          phase: 'running',
          size: SIZE,
          createdAtMs: 0,
          volume: 'build-box-1',
          used: true,
          demand: null,
          problem: null
        }
      ],
      chart: {
        image: '',
        chartVersion: '',
        namespace: 'ci',
        persistence: true,
        volumeRetire: 'reuse',
        storageClass: null,
        storageGib: 10,
        managerCpu: 0,
        managerMemoryMib: 0,
        networkPolicy: false
      },
      volumes: ['build-box-1', 'build-box-2', 'build-box-3', 'build-box-4'],
      errors: []
    }
    const members = new Map([['build-box-3', parked]])

    const plan = {
      create: [],
      delete: [],
      markUsed: [],
      free: [],
      queued: [],
      status: { busy: 1, idle: 0, starting: 0, max: 5, queued: 0 }
    }
    expect(reusableVolumes(result, members)).toEqual(['build-box-3', 'build-box-2', 'build-box-4'])
    expect(volumesToDelete({ result, members, plan, demands: [], maxPods: 5 })).toEqual([])

    // A host the owner removed (paired as `<pod>-<4 hex>`) hands its disk to no other pod.
    const removed = ownerRemovedVolumes(result, ['build-box-4-ab12'])
    expect([...removed]).toEqual(['build-box-4'])
    expect(reusableVolumes(result, members, removed)).toEqual(['build-box-3', 'build-box-2'])
    expect(volumesToDelete({ result, members, plan, demands: [], maxPods: 5, removed })).toEqual([
      'build-box-4'
    ])
  })
})
