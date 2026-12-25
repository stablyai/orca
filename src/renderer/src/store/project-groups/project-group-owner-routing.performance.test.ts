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

it('uses any matching catalog copy and rechecks membership after removal', () => {
  const remote = { id: 'shared', executionHostId: 'runtime:other' as const }
  const ssh = { id: 'shared', connectionId: 'ssh' }
  const paired = { id: 'paired', executionHostId: 'runtime:paired' as const }
  const targets = [remote, paired, { id: 'missing' }]
  const catalog = [remote, ssh, paired]
  expect([...getProjectGroupMoveTargetHosts(catalog, targets, {})]).toEqual([
    ['shared', 'local'],
    ['paired', 'runtime:paired'],
    ['missing', 'local']
  ])
  expect(getProjectGroupMoveTargetHosts([remote, paired], targets, {}).get('shared')).toBe(
    'runtime:other'
  )
  expect(getProjectGroupMoveTargetHosts(catalog, [remote], ssh).size).toBe(0)
  expect(getProjectGroupMoveTargetHosts(catalog, [remote], remote).size).toBe(0)
})
