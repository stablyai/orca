// What a stream or call had on a socket of its own, it keeps on its host's one link: its own
// capabilities, no calls once it ended, and a status check pinned to the socket its call goes on.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { subscribeRemoteRuntimeTransport } from '../../../../shared/remote-runtime/requests/remote-runtime-subscription-transport'
import { sendRemoteRuntimeRequestOnSocket } from '../../../../shared/remote-runtime/requests/remote-runtime-request-socket'
import { defineMethod, defineStreamingMethod } from '../core'
import { startOneLinkHostBehindCell } from '../testing/one-link-host-behind-cell'
let mutations = 0
let refusals = 0
const refuse = defineStreamingMethod({
  name: 'test.refuse',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' },
  params: null,
  handler: async () => {
    refusals += 1
    throw new Error('refused')
  }
})
const mutate = defineMethod({
  name: 'test.mutate',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' },
  params: null,
  handler: async () => ({ count: ++mutations })
})

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  mutations = 0
  refusals = 0
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

describe('streams and calls on a host one link', () => {
  it(
    'never sends a vetted call on a socket other than the one its status came from',
    async () => {
      const { cell, connection, link } = await startOneLinkHostBehindCell([mutate], cleanups)
      expect((await link.request('status.get', undefined, 10_000)).ok).toBe(true)
      let reconnected = false
      const sent = sendRemoteRuntimeRequestOnSocket(
        connection,
        'test.mutate',
        null,
        20_000,
        undefined,
        (status) => expect(status.ok).toBe(true),
        undefined,
        [],
        undefined,
        undefined,
        undefined,
        // Between the status and the call, the link drops and reconnects (to what could be a
        // restarted host).
        async () => {
          if (!reconnected) {
            reconnected = true
            const before = link.socketGeneration.peek()
            cell.cut()
            await vi.waitFor(
              () => {
                expect(link.socketGeneration.peek()).not.toBe(before)
                expect(link.getDiagnostics().state).toBe('ready')
              },
              { timeout: 15_000 }
            )
          }
          return () => true
        }
      )
      await expect(sent).rejects.toThrow()
      expect(mutations).toBe(0)
    },
    // A real host through a cell, with a cut and reconnect.
    40_000
  )

  it(
    'ends a stream the host refused, and never replays it on the next socket',
    async () => {
      const { cell, connection, link } = await startOneLinkHostBehindCell([refuse], cleanups)
      const errors: unknown[] = []
      await subscribeRemoteRuntimeTransport(connection, 'test.refuse', null, 10_000, {
        onResponse: (response) => errors.push(response.ok ? null : response.error.code),
        onError: () => {}
      })
      await vi.waitFor(() => expect(errors).toHaveLength(1))
      expect(link.getDiagnostics().subscriptionCount).toBe(0)
      const before = link.socketGeneration.peek()
      cell.cut()
      await vi.waitFor(() => expect(link.socketGeneration.peek()).not.toBe(before), {
        timeout: 15_000
      })
      expect((await link.request('status.get', undefined, 10_000)).ok).toBe(true)
      expect(refusals).toBe(1)
    },
    /* A real host through a cell, with a cut and reconnect. */ 40_000
  )
})
