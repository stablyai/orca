import { expect, it, vi } from 'vitest'
import { BotItemNumbers } from './bot-item-numbers'

const state = vi.hoisted(() => ({ directory: '/profile-a' }))
vi.mock('../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => state.directory
}))

it('reads the profile in use before answering, again after a switch, and says null when it cannot', async () => {
  const newest: Record<string, number> = { '/profile-a': 737, '/profile-b': 3 }
  let failing = false
  const reads: string[] = []
  const numbers = new BotItemNumbers(async () => {
    reads.push(state.directory)
    if (failing) {
      throw new Error('items database is busy')
    }
    return newest[state.directory] ?? 0
  })
  // Cold start: the first post waits for the read, so a known item keeps its link.
  const coldStart = await numbers.known()
  expect([coldStart?.(737), coldStart?.(738)]).toEqual([true, false])
  numbers.saw(738)
  expect((await numbers.known())?.(738)).toBe(true)
  state.directory = '/profile-b'
  // A write before this profile's read says nothing of its other items.
  numbers.saw(1)
  const switched = await numbers.known()
  expect([switched?.(3), switched?.(737)]).toEqual([true, false])
  state.directory = '/profile-c'
  failing = true
  expect(await numbers.known()).toBeNull()
  expect(reads).toEqual(['/profile-a', '/profile-b', '/profile-c'])
})
