import { expect, it } from 'vitest'
import { createEditFollowAdmission, latestConfirmedEdit } from './edit-follow-admission'

it('discards a late result after leaving and returning to the same scope', () => {
  const follow = createEditFollowAdmission()
  expect(follow.admit(100, 1)).toBeNull()
  follow.arm(100)
  const inA = follow.admit(110, 1)
  expect(inA?.()).toBe(true)
  follow.pause()
  follow.arm(120)
  expect(inA?.()).toBe(false)
  expect(follow.admit(110, 1)).toBeNull()
  const next = follow.admit(130, 2)
  const latest = follow.admit(140, 3)
  expect(next?.()).toBe(false)
  expect(latest?.()).toBe(true)
  expect(follow.admit(140, 3)).toBeNull()
})

it('follows completion order when the earlier journal row finishes last', () => {
  const follow = createEditFollowAdmission()
  follow.arm(100)
  const patch = { head: '@@ -1 +1 @@\n-a\n+b', byteLength: 18, digest: 'fixture', truncated: false }
  const row = (itemId: string, sequence: number, order: number) => ({
    itemId,
    sequence,
    revision: 2,
    observedAt: 90,
    body: { kind: 'diff' as const, path: `/fixture/${itemId}.txt`, patch },
    editFollowReceipt: { completedAt: 110, order }
  })
  const second = row('second-started', 11, 1)
  const pending = follow.admit(second.editFollowReceipt.completedAt, second.editFollowReceipt.order)
  expect(pending?.()).toBe(true)
  const latest = latestConfirmedEdit([row('first-started', 10, 2), second])!
  expect(latest.itemId).toBe('first-started')
  const update = follow.admit(latest.editFollowReceipt.completedAt, latest.editFollowReceipt.order)
  expect(update?.()).toBe(true)
  expect(pending?.()).toBe(false)
})
