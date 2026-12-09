import { expect, it } from 'vitest'
import { VibeAppServerCalls } from './vibe-app-server-calls'
import { VibeAppServerState } from './vibe-app-server-state'
import { handleVibeNotification } from './vibe-app-server-events'
import { VibeLiveUsage } from '../mistral-vibe-analytics/live-usage'

const fail = (error: unknown) => {
  throw error
}
it('interrupts a pending start by its native ID and ignores an acknowledgement after completion', async () => {
  const starts = [Promise.withResolvers<unknown>(), Promise.withResolvers<unknown>()]
  const interrupted: unknown[] = []
  const owner = new VibeAppServerState(new VibeLiveUsage('', fail), () => {}, fail)
  owner.session = { id: 'root' }
  let next = 0
  const calls = new VibeAppServerCalls(
    owner,
    async (method, params) => {
      if (method === 'turn/start') {
        return starts[next++].promise
      }
      if (method === 'turn/interrupt') {
        interrupted.push(params)
        handleVibeNotification(owner, 'turn/completed', {
          sessionId: 'root',
          turn: { id: 'one', status: 'interrupted', inputEntryId: 'p1' }
        })
        return {}
      }
      throw new Error(method)
    },
    {},
    async () => {},
    () => {}
  )
  const send = (id: string) =>
    calls.call(
      'session/prompt',
      { prompt: [{ type: 'text', text: 'Hi' }], _meta: { promptId: id } },
      null
    )
  const first = send('p1')
  await calls.cancel()
  starts[0].resolve({ turn: { id: 'one', status: 'in_progress' } })
  await expect(first).resolves.toEqual({ stopReason: 'cancelled' })
  expect(interrupted).toEqual([{ sessionId: 'root', expectedTurnId: 'one' }])
  const second = send('p2')
  handleVibeNotification(owner, 'turn/completed', {
    sessionId: 'root',
    turn: { id: 'one', status: 'interrupted', inputEntryId: 'p1' }
  })
  handleVibeNotification(owner, 'turn/started', {
    sessionId: 'root',
    turn: { id: 'two', inputEntryId: 'p2' }
  })
  handleVibeNotification(owner, 'turn/completed', {
    sessionId: 'root',
    turn: { id: 'two', inputEntryId: 'p2', status: 'completed', stopReason: 'length' }
  })
  starts[1].resolve({ turn: { id: 'two', status: 'in_progress' } })
  await expect(second).resolves.toEqual({ stopReason: 'max_tokens' })
  expect(owner.activeTurns.size).toBe(0)
})
