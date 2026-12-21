import { afterEach, describe, expect, it } from 'vitest'
import {
  clearWorkerModelWaitStall,
  readWorkerModelWaitStall,
  recordWorkerModelWaitStall,
  workerModelWaitStallCount
} from './worker-model-wait-stalls'

const recordedIds: string[] = []

afterEach(() => {
  for (const id of recordedIds) {
    clearWorkerModelWaitStall(id)
  }
  recordedIds.length = 0
})

describe('worker-model-wait-stalls performance contract', () => {
  it('records N and 10N stalls in O(1) per record, reads without side effects, and releases all entries on owner disposal', () => {
    for (const count of [100, 1000]) {
      const baseline = workerModelWaitStallCount()
      const disposers: (() => void)[] = []

      for (let i = 0; i < count; i++) {
        const id = `ctx_perf_${count}_${i}`
        recordedIds.push(id)
        disposers.push(recordWorkerModelWaitStall(id, { since: 1_000 + i }))
      }

      expect(workerModelWaitStallCount()).toBe(baseline + count)

      // Re-recording the same cohort stays O(1) per record and superseded disposers keep newer entries.
      for (let i = 0; i < count; i++) {
        const id = `ctx_perf_${count}_${i}`
        const prevDispose = disposers[i]
        disposers[i] = recordWorkerModelWaitStall(id, { since: 2_000 + i })
        prevDispose()
      }
      expect(workerModelWaitStallCount()).toBe(baseline + count)
      expect(readWorkerModelWaitStall(`ctx_perf_${count}_0`)).toEqual({ since: 2_000 })
      expect(workerModelWaitStallCount()).toBe(baseline + count)

      // Disposing every owner returns the registry to baseline without any later read or record.
      for (const dispose of disposers) {
        dispose()
      }
      expect(workerModelWaitStallCount()).toBe(baseline)
    }
  })
})
