// @orca-isolated-worker -- The relay's quit flag lasts for the life of the app.
import { afterEach, expect, it, vi } from 'vitest'
import {
  beginProviderRelayQuit,
  detachProviderRelayForQuit
} from '../../../provider-relay/app-provider-relays'
import { CodexSharedServer } from './codex-shared-server'
import { CodexSharedServerLease } from './codex-shared-server-lease'
import { chat, fakeCodex, launch, startThread } from './codex-shared-server-pool-fixture'

afterEach(() => {
  vi.useRealTimers()
})

it('preserves handed-off work when a deadline drains the shared server', async () => {
  vi.useFakeTimers()
  const { connect, servers } = fakeCodex()
  const server = new CodexSharedServer(
    { key: 'shared', launch: launch(), chatEnv: {} },
    () => {},
    async (spec, handlers) =>
      Object.assign(await connect(spec, handlers), {
        relay: {
          reattached: false,
          ownServer: false,
          releaseOutput: () => {},
          endedWork: () => undefined,
          openWork: () => undefined
        }
      })
  )
  await server.ready
  const handed = new CodexSharedServerLease(server, chat().handlers, 'handed')
  const stalled = new CodexSharedServerLease(server, chat().handlers, 'stalled')
  const sibling = new CodexSharedServerLease(server, chat().handlers, 'sibling')
  for (const lease of [handed, stalled, sibling]) {
    server.leases.add(lease)
  }

  const runningThread = await startThread(handed)
  servers[0]!.handlers.onNotification?.('turn/started', {
    threadId: runningThread,
    turn: { id: 'running' }
  })
  const stalledThread = await startThread(stalled)
  const turn = stalled.request(
    'turn/start',
    { threadId: stalledThread, hang: true },
    { timeoutMs: null }
  )
  const failed = expect(turn).rejects.toThrow('turn/start exceeded 120000ms')
  await vi.advanceTimersByTimeAsync(120_000)
  await failed
  const closing = stalled.close()
  await vi.advanceTimersByTimeAsync(5_000)
  await expect(closing).resolves.toBe(false)

  beginProviderRelayQuit()
  await expect(detachProviderRelayForQuit('handed', null)).resolves.toBe(true)
  await handed.close()
  expect(server.leases.has(handed)).toBe(false)
  await sibling.close()

  expect(server.closed).toBe(false)
  expect(server.turns.runningOn(runningThread)).toBe('running')
})
