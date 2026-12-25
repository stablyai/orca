import { expect, it } from 'vitest'
import { containsCards } from './structured-agent-session-account-move-queue'

// #76744 searched the pause once per card, then did the same on release.
it.each([
  [2, 4],
  [200, 400]
])('reads %i pause members once per pass', (size, expected) => {
  const ids = Array.from({ length: size }, (_, i) => String(i))
  let reads = 0
  const pause = new Proxy(ids, {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) {
        reads++
      }
      return Reflect.get(target, key, receiver)
    }
  })
  expect(containsCards(pause, ids)).toBe(true)
  expect(containsCards(pause, [...ids])).toBe(true)
  expect(reads).toBe(expected)
  expect(containsCards(pause, [...ids, 'missing'])).toBe(false)
  expect(containsCards(ids, undefined)).toBe(false)
})
