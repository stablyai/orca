import { expect, it } from 'vitest'
import { createIdleTrimPolicy } from './idle-malloc-trim'

const IDLE = 2_000
const BUSY = 40_000

it('trims once per quiet spell that follows real work, never while busy', () => {
  const policy = createIdleTrimPolicy()
  const trims = [BUSY, BUSY, IDLE, IDLE, IDLE, IDLE, BUSY, IDLE, BUSY, IDLE, IDLE, IDLE].map(policy)
  expect(trims).toEqual([
    false,
    false,
    false,
    true,
    false,
    false,
    false,
    false,
    false,
    false,
    true,
    false
  ])
})
