import {
  TERMINAL_STREAM_INPUT_FLAG_QUERY_REPLY,
  decodeTerminalStreamText,
  type TerminalStreamFrame
} from '#shared/terminal/stream/terminal-stream-protocol'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { isTerminalQueryReply } from '#shared/terminal/protocol/queries/terminal-query-reply'
import { isTerminalInputLockedForClient, sendTerminalStreamInput } from './terminal-input-delivery'
import type {
  TerminalInputSequenceLedger,
  TerminalInputWriteOutcome
} from './terminal-input-sequence-ledger'
import {
  isMultiplexStreamAttached,
  type TerminalMultiplexConnection
} from './terminal-multiplex-connection'
import type { TerminalMultiplexStream } from './terminal-stream-types'

function isInputLocked(runtime: OrcaRuntimeService, stream: TerminalMultiplexStream): boolean {
  return isTerminalInputLockedForClient(runtime, stream.ptyId, stream.client)
}

// Both xterms parse the same output; the host's on-screen pane already answered, and a second
// reply reaches the program as typed input (#9156). New viewers flag synthetic replies in header
// byte 3 so modified F3 (byte-identical to CPR) stays user input; older viewers fall back to bytes.
function isDesktopQueryReply(
  stream: TerminalMultiplexStream,
  text: string,
  isMarkedReply: boolean
): boolean {
  if (stream.isMobile) {
    return false
  }
  return isMarkedReply || (!stream.supportsQueryReplyInputFlag && isTerminalQueryReply(text))
}

export function handleMultiplexInputFrame(
  state: TerminalMultiplexConnection,
  inputSequenceLedger: TerminalInputSequenceLedger,
  stream: TerminalMultiplexStream,
  frame: TerminalStreamFrame
): void {
  const { runtime } = state
  const text = decodeTerminalStreamText(frame.payload)
  // Mobile already has the higher-priority floor, so a rejected desktop claim must not suppress later phone input.
  const inputClaimTail = stream.isMobile ? Promise.resolve(true) : stream.desktopClaimTail
  const inputSessionId = frame.seq > 0 ? stream.inputSessionId : null
  const sequenced = inputSessionId !== null
  const arrivedAt = performance.now()
  const isMarkedReply = ((frame.flags ?? 0) & TERMINAL_STREAM_INPUT_FLAG_QUERY_REPLY) !== 0
  const isReply = isDesktopQueryReply(stream, text, isMarkedReply)
  const isDropped = (): boolean =>
    !text ||
    isInputLocked(runtime, stream) ||
    (isReply && runtime.parts.views.isHostPaneTerminalQueryOwner(stream.ptyId))
  // Mark policy-dropped locked/unclaimed input applied so replay cannot run it later; empty sequences fill abandoned slots.
  const deliver = async (): Promise<TerminalInputWriteOutcome> => {
    if (isDropped()) {
      return 'applied'
    }
    const claimed = await inputClaimTail
    if (stream.exitDrainTimer) {
      return 'refused'
    }
    if (isInputLocked(runtime, stream)) {
      return 'applied'
    }
    if (!claimed) {
      // A claim that outlived its stream proves no policy drop; the successor stream resends this input.
      return isMultiplexStreamAttached(state, stream) ? 'applied' : 'refused'
    }
    const answer = isReply
      ? runtime.parts.views.terminalViewSubscribers.sharedQueryAnswers.answer(
          stream.ptyId,
          runtime.parts.output.outputSequences.numberingOf(stream.ptyId),
          stream,
          text,
          isMarkedReply
        )
      : null
    if (answer?.isRepeated) {
      return 'applied'
    }
    const outcome = await sendTerminalStreamInput(runtime, {
      terminal: stream.terminal,
      text,
      client: stream.client,
      isMobile: stream.isMobile,
      getDesktopBridgeRequesterPeerKey: state.getDesktopBridgeRequesterPeerKey,
      isQueryReply: isMarkedReply,
      supportsQueryReplyInputFlag: stream.supportsQueryReplyInputFlag,
      arrivedAt,
      // Ack only after provider handoff because clients delete their replay copy.
      requireWriteSettlement: sequenced
    })
    if (outcome === 'rejected' || outcome === 'paused') {
      answer?.undo()
    }
    if (!sequenced && outcome !== 'paused') {
      state.notifyStreamWriteUnavailable(stream, outcome)
    }
    return outcome === 'delivered' || outcome === 'paused'
      ? 'applied'
      : outcome === 'rejected'
        ? 'refused'
        : 'delivery-unknown'
  }
  if (inputSessionId === null) {
    if (isDropped()) {
      return
    }
    stream.unsequencedInputTail = stream.unsequencedInputTail.then(deliver).catch(() => undefined)
    return
  }
  // Ack duplicates too because prior ack may be lost; refusals request in-stream resend, never remount.
  void inputSequenceLedger
    .admit(stream.ptyId, inputSessionId, frame.seq, deliver)
    .then((admission) => state.sendInputAck(stream, admission.appliedSeq, admission.kind))
}
