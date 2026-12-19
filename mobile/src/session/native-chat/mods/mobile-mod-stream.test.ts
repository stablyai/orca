import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ConnectionState } from '../../../transport/connection/connection-state'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { openMobileModStream } from './mobile-mod-stream'

const ROSTER = {
  type: 'roster',
  roster: { panes: [], shownId: null, focusedId: null, focusRequestedId: null }
}

function host() {
  let state: ConnectionState = 'connected'
  const watchers = new Set<(next: ConnectionState) => void>()
  const streams: { send: (frame: unknown) => void; closed: boolean }[] = []
  const client = {
    getState: () => state,
    onStateChange: (watcher: (next: ConnectionState) => void) => {
      watchers.add(watcher)
      return () => watchers.delete(watcher)
    },
    subscribe: (_method: string, _params: unknown, send: (frame: unknown) => void) => {
      const stream = { send, closed: false }
      streams.push(stream)
      return () => {
        stream.closed = true
      }
    }
  } as unknown as RpcClient
  return {
    client,
    streams,
    connection: (next: ConnectionState) => {
      state = next
      watchers.forEach((watcher) => watcher(next))
    }
  }
}

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

it('keeps one stream across ends, refusals and reconnects, and none after its stop', () => {
  const { client, streams, connection } = host()
  const onOpened = vi.fn<() => void>()
  const onEvent = vi.fn<() => void>()
  const stop = openMobileModStream(client, 'session', { onEvent, onOpened })
  streams[0]!.send(ROSTER)
  streams[0]!.send(ROSTER)
  expect(onOpened).toHaveBeenCalledTimes(1)

  // The client replays an open stream after a reconnect, so what is drawn is asked for again.
  connection('disconnected')
  connection('connected')
  streams[0]!.send(ROSTER)
  expect(streams).toHaveLength(1)
  expect(onOpened).toHaveBeenCalledTimes(2)

  // An ended stream opens again after a wait that grows while it keeps failing.
  streams[0]!.send({ type: 'end' })
  expect(streams[0]!.closed).toBe(true)
  vi.advanceTimersByTime(250)
  expect(streams).toHaveLength(2)
  streams[1]!.send({ type: 'end' })
  vi.advanceTimersByTime(250)
  expect(streams).toHaveLength(2)
  vi.advanceTimersByTime(250)
  expect(streams).toHaveLength(3)

  // Frames of a lost stream no longer count.
  onEvent.mockClear()
  streams[1]!.send(ROSTER)
  expect(onEvent).not.toHaveBeenCalled()

  // A host that refuses phones is asked again only on a new connection.
  streams[2]!.send({ type: 'error', error: { code: 'forbidden', message: 'no' } })
  vi.advanceTimersByTime(120_000)
  expect(streams).toHaveLength(3)
  connection('disconnected')
  connection('connected')
  expect(streams).toHaveLength(4)

  stop()
  expect(streams[3]!.closed).toBe(true)
  connection('disconnected')
  connection('connected')
  expect(streams).toHaveLength(4)
})
