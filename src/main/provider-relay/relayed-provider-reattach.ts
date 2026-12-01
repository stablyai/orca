import type { EventEmitter } from 'node:events'
import { Readable, Writable } from 'node:stream'
import { notifyProviderChild } from '../provider-process/provider-child'
import type {
  ProviderRelayDetachPolicy,
  ProviderRelayExit
} from '../daemon/protocol/daemon-provider-relay-protocol'
import type { ProviderRelayChannel } from './provider-relay-channel'
import type { ProviderRelayRecordTaking } from './relayed-provider-consumption'
import type { ProviderRelayAckFloor, RelayedProviderOutput } from './relayed-provider-output'
import {
  attachContinuation,
  type ProviderRelayItemContinuation
} from './relayed-provider-continuation'
import { letGoOfExitedRelay, type RelayState } from './relayed-provider-input'

export function failRelayedStart(
  options: RelayedProviderChildOptions,
  output: RelayedProviderOutput,
  unbindRelay: () => void,
  rejectReady: (error: Error) => void,
  end: (exit: ProviderRelayExit, lost: boolean) => void,
  error: unknown
): Error {
  const failure = error instanceof Error ? error : new Error(String(error))
  rejectReady(failure)
  if (output.holding) {
    output.stop()
    unbindRelay()
    void options.channel.detach(options.relayId, options.policy()).catch(() => {})
  }
  end({ code: null, signal: null }, true)
  return failure
}

export function finishRelayedChildStreams(
  child: EventEmitter & { stdout: Readable; stderr: Readable; stdin: Writable },
  output: RelayedProviderOutput,
  unbindRelay: () => void,
  exit: ProviderRelayExit,
  signalCode: NodeJS.Signals | null,
  exitDrainWaitMs: number
): void {
  if (exit.stderrTail) {
    child.stderr.push(exit.stderrTail)
  }
  child.stderr.push(null)
  child.stdout.push(null)
  child.stdin.destroy()
  // The chat hears of the exit only after its reader took the last output, and then a turn later still.
  const taken = output.allTaken(exitDrainWaitMs)
  void taken.then(() => letGoOfExitedRelay(output, unbindRelay))
  void taken.then(() =>
    setImmediate(() => {
      notifyProviderChild(child, 'exit', exit.code, signalCode)
      setImmediate(() => notifyProviderChild(child, 'close', exit.code, signalCode))
    })
  )
}

export function createRelayedStdout(
  output: () => RelayedProviderOutput
): Readable & { relayRecords: ProviderRelayRecordTaking } {
  return Object.assign(
    new Readable({
      read: () => {
        output().wakeRelease()
      }
    }),
    {
      relayRecords: {
        claim: () => output().recordTaking.claim(),
        taken: () => output().recordTaking.taken(),
        uncounted: () => output().recordTaking.uncounted(),
        seq: () => output().recordTaking.seq?.() ?? null
      }
    }
  )
}

export function createRelayedStdin(
  onChunks: (chunks: unknown[], callback: (error?: Error | null) => void) => void,
  onFinal: () => Promise<void>
): Writable {
  return new Writable({
    decodeStrings: false,
    write: (chunk: unknown, _encoding, callback) => onChunks([chunk], callback),
    writev: (chunks, callback) =>
      onChunks(
        chunks.map((entry) => entry.chunk),
        callback
      ),
    final: (callback) => {
      void onFinal().finally(() => callback())
    }
  })
}

export type RelayedProviderChildOptions = {
  channel: ProviderRelayChannel
  relayId: string
  pid: number
  /** Read at each attach and detach, so a settings change applies to the next one. */
  policy: () => ProviderRelayDetachPolicy
  /** During quit a dropped stream is the hand-off itself, not a fault to recover from. */
  quitting?: () => boolean
  /** Acks wait for it; false (streamed text not saved yet) skips the ack unless `force` saved it. */
  durable?: (force: boolean) => Promise<boolean>
  /** Holds output until `releaseOutput()`, except the lines this lets through (answers to new requests). */
  passWhileHeld?: (line: string) => boolean
  ackFloor?: ProviderRelayAckFloor
  /** Re-keys items a cap-cut replay starts inside, so they never overwrite their saved rows. */
  continuation?: ProviderRelayItemContinuation
  /** Cap for pre-release held output and in-release tail buffering (defaults to 64 MiB). */
  heldMaxChars?: number
  /** Entry cap for held output (defaults to 131,072). */
  heldMaxEntries?: number
  /** Stall deadline before a paused reader / held release stops holding back a parked daemon exit. */
  exitDrainWaitMs?: number
}

export type ReattachContext = {
  options: RelayedProviderChildOptions
  output: RelayedProviderOutput
  preambleWaitMs: number
  state: () => RelayState
  setState: (next: RelayState) => void
  handedOff: () => boolean
  releaseStarted: () => boolean
  setReattached: (promise: Promise<void>) => void
  onQuitting: () => void
  onReattached: () => void
  onFailed: () => void
}

/** Reattaches a relay after a dropped stream or a tail-overflow pause during release. */
export async function reattachRelayedChild(
  context: ReattachContext,
  fromTailOverflow: boolean,
  lastTailReattachSeq?: { value: number | null }
): Promise<void> {
  if (context.state() !== 'attached' || context.handedOff()) {
    return
  }
  const { options, output } = context
  if (!fromTailOverflow && options.quitting?.()) {
    context.onQuitting()
    return
  }
  context.setState('reattaching')
  const daemonPid = options.channel.daemonPid
  const done = Promise.withResolvers<void>()
  context.setReattached(done.promise)
  try {
    if (!fromTailOverflow) {
      await options.channel.client.ensureConnected()
      if (options.channel.daemonPid !== daemonPid) {
        throw new Error('A different terminal host answered')
      }
    }
    if (context.state() !== 'reattaching' || context.handedOff()) {
      return
    }
    const fromSeq = fromTailOverflow ? output.beginTailReattach() : output.restartAt()
    if (fromTailOverflow && lastTailReattachSeq) {
      if (lastTailReattachSeq.value !== null && fromSeq <= lastTailReattachSeq.value) {
        throw new Error('Tail-overflow reattach made no cursor progress')
      }
      lastTailReattachSeq.value = fromSeq
    }
    const result = await options.channel.attach(options.relayId, fromSeq, options.policy())
    if (context.state() !== 'reattaching' || context.handedOff()) {
      return
    }
    if (fromTailOverflow) {
      await output.awaitTailReattach(result, fromSeq, context.preambleWaitMs)
      if (context.state() !== 'reattaching' || context.handedOff()) {
        return
      }
    }
    output.finishTailReattach()
    output.deliveredPending.forgetSettled(fromSeq, result.pending)
    if (options.continuation) {
      output.mergeContinuation(
        attachContinuation(options.continuation, options.relayId, fromSeq, result)
      )
    }
    context.setState('attached')
    if (fromTailOverflow || context.releaseStarted()) {
      context.onReattached()
    }
  } catch {
    if (context.handedOff() || context.state() === 'exited' || context.state() === 'detached') {
      return
    }
    context.onFailed()
  } finally {
    done.resolve()
  }
}
