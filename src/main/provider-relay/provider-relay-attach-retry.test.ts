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
import { DaemonClientListeners } from '../daemon/transport/client/daemon-client-listener-registry'
import { ProviderRelayRefusedError } from '../daemon/protocol/provider-relay-refusal'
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
    connectedListeners: new DaemonClientListeners<() => void>(),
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
    const notFound: Answer = { error: new ProviderRelayRefusedError('relay_not_found') }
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
})
