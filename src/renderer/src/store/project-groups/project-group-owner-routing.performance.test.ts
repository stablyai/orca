import { expect, it } from 'vitest'
import { getProjectGroupMoveTargetHosts } from './project-group-owner-routing'

// STA-34359: #80915 scanned the catalog for every destination before either submenu opened.
it('reads the catalog once for all move target hosts', () => {
  let reads = 0
  const targets = Array.from({ length: 100 }, (_, index) => ({
    id: String(index),
    executionHostId: 'runtime:other' as const
  }))
  const catalog = targets.map(({ id, executionHostId }) => ({
    get id() {
      reads++
      return id
    },
    executionHostId
  }))
  expect(getProjectGroupMoveTargetHosts(catalog, targets, {}).size).toBe(100)
  expect(reads).toBe(100)
})
