// STA-19116: a same-host reattach that times out is retried a bounded number of times, only on a
// daemon that tags every event with its attach, and never once quit, hand-off or a newer transport
// says it no longer matters. A relay removed in the meantime still reports its real exit.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DaemonConnectionLostError,
  DaemonRequestTimeoutError
} from '../daemon/protocol/daemon-errors'
import type {
  ProviderRelayAttachResult,
  ProviderRelayDetachPolicy,
  ProviderRelayExit
} from '../daemon/protocol/daemon-provider-relay-protocol'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import { RELAY_ATTACH_ATTEMPTS } from './provider-relay-attach-retry'
import { ProviderRelayChannel, type ProviderRelaySink } from './provider-relay-channel'
import { RelayedProviderChild } from './relayed-provider-child'

const RELAY = 'relay-1'
const POLICY: ProviderRelayDetachPolicy = { idleStopMs: null, markers: [] }
const RECORD = '{"method":"item/completed","params":{"diff":"…long…"}}'
const EXIT: ProviderRelayExit = { code: 0, signal: null }

type Answer = { result: (id: string) => ProviderRelayAttachResult } | { error: Error }

function attachResult(attachmentId?: string): ProviderRelayAttachResult {
  return {
    replayThroughSeq: 7,
    pending: [],
    maxClientRequestId: null,
    initializeResultSent: false,
    stderrTail: '',
    exit: null,
    ...(attachmentId === undefined ? {} : { attachmentId })
  }
}

const echoed: Answer = { result: (id) => attachResult(id) }
const unechoed: Answer = { result: () => attachResult() }
const timedOut: Answer = { error: new DaemonRequestTimeoutError('Request relayAttach timed out') }

function harness(answers: Answer[], paused?: () => boolean) {
  let emit: (event: unknown) => void = () => {}
  let closed: (explicit: boolean) => void = () => {}
  const ids: string[] = []
  // Runs as each attach is sent, before its answer: what the daemon wrote meanwhile.
  const onSent: ((id: string) => void)[] = []
  const client = {
    getDaemonIdentity: () => ({ pid: 4242, launchNonce: 'daemon-start-1' }),
    getAuthenticatedConnectionGeneration: () => 1,
    ensureConnected: async () => {},
    onEvent: (listener: (event: unknown) => void) => {
      emit = listener
      return () => {}
    },
    onConnectionClosed: (listener: (explicit: boolean) => void) => {
      closed = listener
      return () => {}
    },
    request: async (type: string, payload: { attachmentId: string }) => {
      if (type !== 'relayAttach') {
        return {}
      }
      ids.push(payload.attachmentId)
      onSent[ids.length - 1]?.(payload.attachmentId)
      const answer = answers[ids.length - 1]
      if (!answer) {
        throw new Error('test: no answer planned')
      }
      if ('error' in answer) {
        throw answer.error
      }
      return answer.result(payload.attachmentId)
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bind, attach, reattach and event routing call only the members stubbed above.
  const channel = new ProviderRelayChannel(client as unknown as DaemonClient)
  const seen: string[] = []
  const sink: ProviderRelaySink = {
    ...(paused ? { paused } : {}),
    line: (_event, seq, line) => seen.push(`${seq}:${line}`),
    exit: (exit) => seen.push(`exit:${exit.code}`),
    ackWanted: () => {},
    disconnected: () => {},
    hostStopped: () => {},
    unbound: () => {}
  }
  channel.bind(RELAY, sink)
  const send = (event: string, payload: Record<string, unknown>): void =>
    emit({ type: 'event', event, sessionId: RELAY, payload })
  return { channel, ids, onSent, seen, send, dropStream: () => closed(false) }
}

describe('bounded same-host reattach', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('retries a timed-out attach; the stalled one’s half record is dropped, the retry’s arrives once', async () => {
    const { channel, ids, onSent, seen, send } = harness([echoed, timedOut, echoed])
    await channel.attach(RELAY, 0, POLICY)
    // The stalled attach got its record's first piece out; its remainder lands during the retry.
    onSent[1] = (id) =>
      send('relayData', { seq: 7, line: RECORD.slice(0, 20), more: true, attachmentId: id })
    onSent[2] = (id) => {
      send('relayData', { seq: 7, line: RECORD.slice(20), attachmentId: ids[1] })
      send('relayData', { seq: 7, line: RECORD, attachmentId: id })
    }
    const reattaching = channel.reattach(
      RELAY,
      () => 6,
      () => POLICY,
      () => true
    )
    await vi.runAllTimersAsync()

    await expect(reattaching).resolves.toMatchObject({ fromSeq: 6 })
    expect(ids).toHaveLength(3)
    expect(seen).toEqual([`7:${RECORD}`])
  })

  it('never retries on a daemon that did not echo the attach ID (an older daemon)', async () => {
    const { channel, ids } = harness([unechoed, timedOut, echoed])
    await channel.attach(RELAY, 0, POLICY)
    const reattaching = channel.reattach(
      RELAY,
      () => 6,
      () => POLICY,
      () => true
    )
    const outcome = expect(reattaching).rejects.toBeInstanceOf(DaemonRequestTimeoutError)
    await vi.runAllTimersAsync()
    await outcome

    expect(ids).toHaveLength(2)
  })

  it('gives up after its attempts, as a lost agent does today', async () => {
    const { channel, ids } = harness([echoed, timedOut, timedOut, timedOut, echoed])
    await channel.attach(RELAY, 0, POLICY)
    const reattaching = channel.reattach(
      RELAY,
      () => 6,
      () => POLICY,
      () => true
    )
    const outcome = expect(reattaching).rejects.toBeInstanceOf(DaemonRequestTimeoutError)
    await vi.runAllTimersAsync()
    await outcome

    expect(ids).toHaveLength(1 + RELAY_ATTACH_ATTEMPTS)
  })

  it('rechecks before every dispatch: a quit or hand-off during the backoff sends nothing more', async () => {
    const { channel, ids } = harness([echoed, timedOut, echoed])
    await channel.attach(RELAY, 0, POLICY)
    let current = true
    const reattaching = channel.reattach(
      RELAY,
      () => 6,
      () => POLICY,
      () => current
    )
    await vi.advanceTimersByTimeAsync(0)
    current = false
    await vi.runAllTimersAsync()

    await expect(reattaching).resolves.toBeNull()
    expect(ids).toHaveLength(2)
  })

  it('delivers the real exit when the relay ended and was removed under the stalled attach', async () => {
    const notFound: Answer = { error: new Error('Relay not found') }
    const { channel, ids, onSent, seen, send } = harness([echoed, timedOut, notFound])
    await channel.attach(RELAY, 0, POLICY)
    // The stalled attach's exit arrives once the retry is current, so it is dropped and kept; the
    // daemon then removed the finished relay, and the retry finds it gone.
    onSent[2] = () => send('relayExit', { ...EXIT, attachmentId: ids[1] })
    const reattaching = channel.reattach(
      RELAY,
      () => 6,
      () => POLICY,
      () => true
    )
    await vi.runAllTimersAsync()

    await expect(reattaching).resolves.toBeNull()
    expect(seen).toEqual(['exit:0'])
  })

  it('an attach the daemon never got leaves the previous attach current', async () => {
    const lost: Answer = { error: new DaemonConnectionLostError('Not connected') }
    const { channel, ids, seen, send } = harness([echoed, lost])
    await channel.attach(RELAY, 0, POLICY)
    await expect(channel.attach(RELAY, 6, POLICY)).rejects.toBeInstanceOf(DaemonConnectionLostError)
    send('relayData', { seq: 7, line: RECORD, attachmentId: ids[0] })

    expect(seen).toEqual([`7:${RECORD}`])
  })

  it('waits briefly for a stale exit that arrives after "Relay not found" (sockets are unordered)', async () => {
    const notFound: Answer = { error: new Error('Relay not found') }
    const { channel, ids, seen, send } = harness([echoed, timedOut, notFound])
    await channel.attach(RELAY, 0, POLICY)
    const reattaching = channel.reattach(
      RELAY,
      () => 6,
      () => POLICY,
      () => true
    )
    // The retry's "Relay not found" is handled first; the stalled attach's exit lands 500 ms later.
    await vi.advanceTimersByTimeAsync(1_500)
    send('relayExit', { ...EXIT, attachmentId: ids[1] })
    await vi.runAllTimersAsync()

    await expect(reattaching).resolves.toBeNull()
    expect(seen).toEqual(['exit:0'])
  })

  it('gives up on a stale exit that never comes, after a bounded wait', async () => {
    const notFound: Answer = { error: new Error('Relay not found') }
    const { channel, seen } = harness([echoed, timedOut, notFound])
    await channel.attach(RELAY, 0, POLICY)
    const reattaching = channel.reattach(
      RELAY,
      () => 6,
      () => POLICY,
      () => true
    )
    const outcome = expect(reattaching).rejects.toThrow('Relay not found')
    await vi.runAllTimersAsync()
    await outcome

    expect(seen).toEqual([])
  })

  it('a hand-off during the retry is not given the stale exit, as route() would not give it', async () => {
    const notFound: Answer = { error: new Error('Relay not found') }
    let handingOff = false
    const { channel, ids, onSent, seen, send } = harness(
      [echoed, timedOut, notFound],
      () => handingOff
    )
    await channel.attach(RELAY, 0, POLICY)
    onSent[2] = () => {
      send('relayExit', { ...EXIT, attachmentId: ids[1] })
      handingOff = true
    }
    const reattaching = channel.reattach(
      RELAY,
      () => 6,
      () => POLICY,
      () => true
    )
    const outcome = expect(reattaching).rejects.toThrow('Relay not found')
    await vi.runAllTimersAsync()
    await outcome

    expect(seen).toEqual([])
  })

  it('a quit during the retry still delivers a removed relay’s real exit instead of losing it', async () => {
    const notFound: Answer = { error: new Error('Relay not found') }
    let quitting = false
    const { channel, ids, onSent, seen, send } = harness([echoed, timedOut, notFound])
    await channel.attach(RELAY, 0, POLICY)
    onSent[2] = () => {
      quitting = true
      send('relayExit', { ...EXIT, code: 3, attachmentId: ids[1] })
    }
    const reattaching = channel.reattach(
      RELAY,
      () => 6,
      () => POLICY,
      () => true,
      () => quitting
    )
    await vi.runAllTimersAsync()

    await expect(reattaching).resolves.toBeNull()
    expect(seen).toEqual(['exit:3'])
  })

  it('a quit during the backoff sends no further attach', async () => {
    let quitting = false
    const { channel, ids } = harness([echoed, timedOut, echoed])
    await channel.attach(RELAY, 0, POLICY)
    const reattaching = channel.reattach(
      RELAY,
      () => 6,
      () => POLICY,
      () => true,
      () => quitting
    )
    await vi.advanceTimersByTimeAsync(0)
    quitting = true
    await vi.runAllTimersAsync()

    await expect(reattaching).resolves.toBeNull()
    expect(ids).toHaveLength(2)
  })

  it('a child that quits during the retry ends with the removed relay’s real exit, not as lost', async () => {
    const notFound: Answer = { error: new Error('Relay not found') }
    let quitting = false
    const { channel, ids, onSent, send, dropStream } = harness([echoed, timedOut, notFound])
    const child = new RelayedProviderChild({
      channel,
      relayId: RELAY,
      pid: 42,
      policy: () => POLICY,
      quitting: () => quitting
    })
    await child.start(0)
    onSent[2] = () => {
      quitting = true
      send('relayExit', { ...EXIT, code: 3, attachmentId: ids[1] })
    }
    dropStream()
    await vi.runAllTimersAsync()

    expect(child.exited).toMatchObject({ code: 3, signal: null })
    expect(child.outcomeLost).toBeUndefined()
  })

  it('a quit during an attach failure hands off instead of ending the child as lost', async () => {
    const lost: Answer = { error: new DaemonConnectionLostError('Not connected') }
    let quitting = false
    const { channel, onSent, dropStream } = harness([echoed, lost])
    const child = new RelayedProviderChild({
      channel,
      relayId: RELAY,
      pid: 42,
      policy: () => POLICY,
      quitting: () => quitting
    })
    await child.start(0)
    onSent[1] = () => {
      quitting = true
    }
    dropStream()
    await vi.runAllTimersAsync()

    expect(child.handedOff).toBe(true)
    expect(child.exited).toBeNull()
    expect(child.outcomeLost).toBeUndefined()
  })

  it('a quit during a timed-out attach stops without sleeping for backoff', async () => {
    let quitting = false
    const { channel, ids, onSent } = harness([echoed, timedOut, echoed])
    await channel.attach(RELAY, 0, POLICY)
    onSent[1] = () => {
      quitting = true
    }
    const reattaching = channel.reattach(
      RELAY,
      () => 6,
      () => POLICY,
      () => true,
      () => quitting
    )

    await expect(reattaching).resolves.toBeNull()
    expect(vi.getTimerCount()).toBe(0)
    expect(ids).toHaveLength(2)
  })
})
