import { expect, it } from 'vitest'
import { refreshRuntimeProjectWorktreesAndLineage } from './runtime-project-refresh-scheduler'

it('drains the queue beside a stalled repo, then takes lineage after all probes settle', async () => {
  const stalled = Promise.withResolvers<void>()
  const settled: string[] = []
  const refresh = refreshRuntimeProjectWorktreesAndLineage(
    'host',
    [{ id: 'slow' }, { id: 'broken' }, { id: 'last' }, { id: 'last' }],
    async (id) => {
      if (id === 'slow') {
        await stalled.promise
      } else if (id === 'broken') {
        throw new Error('unavailable')
      } else {
        stalled.resolve()
      }
      settled.push(id)
    },
    async () => {
      settled.push('lineage')
    },
    2
  )
  await expect(refresh).rejects.toThrow('broken')
  expect(settled).toEqual(['last', 'slow', 'lineage'])
})
