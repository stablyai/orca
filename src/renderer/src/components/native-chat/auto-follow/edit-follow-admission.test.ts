import { expect, it } from 'vitest'
import { createEditFollowAdmission } from './edit-follow-admission'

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
