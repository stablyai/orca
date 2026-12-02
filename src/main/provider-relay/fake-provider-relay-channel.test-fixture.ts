import type { ProviderRelayAttachResult } from '../daemon/protocol/daemon-provider-relay-protocol'
import type { ProviderRelayChannel, ProviderRelaySink } from './provider-relay-channel'

/** An attach that replays nothing and holds no request, for tests to override. */
export const EMPTY_RELAY_ATTACH: ProviderRelayAttachResult = {
  replayThroughSeq: 0,
  pending: [],
  maxClientRequestId: null,
  initializeResultSent: false,
  stderrTail: '',
  exit: null
}

/**
 * One relay's daemon channel; `sink()` is what the child bound, for the test to send events on.
 * `connect` is what a reattach after a dropped stream waits on; `write` and `detach` default to
 * accepting at once.
 */
export function fakeProviderRelayChannel(members: {
  attach: () => Promise<ProviderRelayAttachResult>
  ack?: (relayId: string, seq: number, keepFrom?: number) => Promise<unknown>
  /** A same-host reattach after a dropped stream; `current` is its dispatch check (quit included). */
  reattach?: (current: () => boolean) => Promise<unknown>
  detach?: (relayId: string) => Promise<unknown>
  write?: (relayId: string, data: string) => Promise<unknown>
  connect?: () => Promise<unknown>
}): {
  channel: ProviderRelayChannel
  sink: () => ProviderRelaySink
  /** Hands the child one line of the agent's output, as the daemon's next spool record. */
  emit: (line: string) => void
} {
  let bound: ProviderRelaySink | null = null
  let seq = 0
  const fake = {
    bind: (_relayId: string, sink: ProviderRelaySink) => {
      bound = sink
      return () => {}
    },
    attach: members.attach,
    ack: members.ack ?? (async () => ({})),
    reattach: (
      _relayId: string,
      _fromSeq: () => number,
      _policy: unknown,
      current: () => boolean,
      quitting?: () => boolean
    ) => (members.reattach ?? (async () => null))(() => current() && !quitting?.()),
    detach: members.detach ?? (async () => ({})),
    isBound: () => false,
    scheduleAck: (run: () => void) => {
      const timer = setTimeout(run, 1_000)
      return () => clearTimeout(timer)
    },
    write: members.write ?? (async () => ({})),
    close: async () => ({}),
    release: () => {},
    daemonPid: 1,
    client: { ensureConnected: members.connect ?? (async () => {}) },
    // As the real channel: a dropped stream reattaches once its daemon answers again.
    reattach: async (
      _relayId: string,
      fromSeq: () => number,
      _policy: unknown,
      current: () => boolean
    ) => {
      await fake.client.ensureConnected()
      if (!current()) {
        return null
      }
      const cursor = fromSeq()
      const result = await members.attach()
      return current() ? { fromSeq: cursor, result } : null
    }
  }
  const sink = () => {
    if (!bound) {
      throw new Error('The child has not bound its relay yet')
    }
    return bound
  }
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a relayed child calls only these members
    channel: fake as unknown as ProviderRelayChannel,
    sink,
    emit: (line) => sink().line('relayData', ++seq, line)
  }
}
