import { expect, it } from 'vitest'
import {
  armCursorLoginSpawnHoldForTests,
  cursorLoginSpawnGate,
  releaseCursorLoginAcrossSpawn,
  resetCursorLoginSelectionForTests
} from './cursor-login-selection'

it('releases only the launch that took the hold', async () => {
  resetCursorLoginSelectionForTests()
  armCursorLoginSpawnHoldForTests('chat-a')
  armCursorLoginSpawnHoldForTests('chat-b')
  let open = false
  const pending = cursorLoginSpawnGate().then(() => {
    open = true
  })
  releaseCursorLoginAcrossSpawn('chat-a')
  releaseCursorLoginAcrossSpawn('missing')
  for (let step = 0; step < 4; step += 1) {
    await Promise.resolve()
  }
  expect(open).toBe(false)
  releaseCursorLoginAcrossSpawn('chat-b')
  await pending
  expect(open).toBe(true)
  resetCursorLoginSelectionForTests()
})
