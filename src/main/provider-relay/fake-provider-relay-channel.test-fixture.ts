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

/** One relay's daemon channel; `sink()` is what the child bound, for the test to send events on. */
export function fakeProviderRelayChannel(members: {
  attach: () => Promise<ProviderRelayAttachResult>
  ack?: (relayId: string, seq: number, keepFrom?: number) => Promise<unknown>
  /** A same-host reattach after a dropped stream; `current` is its dispatch check (quit included). */
  reattach?: (current: () => boolean) => Promise<unknown>
  detach?: (relayId: string) => Promise<unknown>
}): { channel: ProviderRelayChannel; sink: () => ProviderRelaySink } {
  let bound: ProviderRelaySink | null = null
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
    close: async () => ({})
  }
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a relayed child calls only these members
    channel: fake as unknown as ProviderRelayChannel,
    sink: () => {
      if (!bound) {
        throw new Error('The child has not bound its relay yet')
      }
      return bound
    }
  }
}
