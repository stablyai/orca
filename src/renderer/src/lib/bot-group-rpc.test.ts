import { afterEach, expect, it, vi } from 'vitest'
import type { sendBotGroupMessage } from './bot-group-rpc'

type Post = Parameters<typeof sendBotGroupMessage>[1]

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.resetModules()
})

// Catches a message posted twice: handed back as unsent after the room had already taken it.
it('asks for a post by its id once Orca is back when its answer was lost', async () => {
  vi.useFakeTimers({ now: 100_000 })
  let tellAway!: (since: number | null) => void
  const room = new Map<string, Post>()
  const asked: number[] = []
  const call = async ({ params }: { params: Post }) => {
    asked.push(Date.now())
    const known = room.has(params.messageId)
    room.set(params.messageId, params)
    return known
      ? { id: 'x', ok: true, result: { message: { id: params.messageId } } }
      : { id: 'x', ok: false, error: { code: 'backend_unavailable', message: 'gone' } }
  }
  vi.stubGlobal('window', {
    addEventListener: () => {},
    removeEventListener: () => {},
    api: {
      runtime: { call },
      orcaAway: {
        readSince: async () => null,
        onSinceChanged: (listener: typeof tellAway) => {
          tellAway = listener
          return () => {}
        }
      }
    }
  })
  const { sendBotGroupMessage } = await import('./bot-group-rpc')
  const sent = sendBotGroupMessage(
    { hostId: 'local' },
    { groupId: 'g', revision: 1, messageId: 'm', text: 'Ship it' },
    () => {}
  )
  // The window can hear of the lost answer before it hears that Orca is gone.
  await vi.advanceTimersByTimeAsync(200)
  tellAway(Date.now())
  await vi.advanceTimersByTimeAsync(8_000)
  expect(asked).toEqual([100_000])
  tellAway(null)
  await vi.advanceTimersByTimeAsync(2_000)
  await expect(sent).resolves.toEqual({ id: 'm' })
  expect(room.size).toBe(1)
  expect(asked).toHaveLength(2)
})
