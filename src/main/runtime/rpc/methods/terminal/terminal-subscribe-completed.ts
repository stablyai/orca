import {
  encodeTerminalStreamFrame,
  type TerminalStreamOpcode
} from '../../../../../shared/terminal/stream/terminal-stream-protocol'
import { stripAnsiEscapeSequences } from '../../../../../shared/terminal/protocol/escape/ansi-escape-sequences'
import type {
  CompletedProgramExit,
  CompletedProgramOutput
} from '../../../../../shared/terminal/pty/launch/terminal-completed-output'
import type { TerminalExitCause } from '../../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import { sendSnapshotFrames } from './terminal-snapshot-publication'
import { allocateTerminalSubscriptionStreamId } from './terminal-subscription-stream-id'
import type { TerminalSubscriptionRegistration } from './terminal-subscription-registration'
import type { RpcBinarySender } from '../../transports/rpc-binary-sender'
import type { TerminalSubscriptionArgs } from './terminal-subscribe-types'

export function sendCompletedTerminalSnapshot(
  sendFrame: Parameters<typeof sendSnapshotFrames>[0],
  completed: CompletedProgramOutput
): void {
  sendSnapshotFrames(sendFrame, {
    kind: 'scrollback',
    ...completed,
    ...programExitMetadata(completed)
  })
}

/** Viewers read how a program ended from its cause; the code is null where no status was vouched for. */
export function programExitMetadata(completed: CompletedProgramExit): {
  programExitCode: number | null
  programExitCause: TerminalExitCause
} {
  return { programExitCode: completed.exitCode, programExitCause: completed.exitCause }
}

export function finishBinarySubscriptionOnExit(
  { runtime, registration, ptyId }: TerminalSubscriptionArgs,
  sendFrame: Parameters<typeof sendSnapshotFrames>[0],
  flush: () => void
): void {
  registration.releaseOnPtyExit(ptyId, () => {
    if (!runtime.programPaneHasExited?.(ptyId)) {
      return
    }
    return runtime.settledCompletedProgramOutput(ptyId).then((completed) => {
      if (completed && !registration.released) {
        flush()
        sendCompletedTerminalSnapshot(sendFrame, completed)
      }
    })
  })
}

/** A finished program pane has no stream: its kept last screen goes out as the one snapshot a live
 *  subscribe would send first, then `end`, so viewers paint it the way they paint any snapshot. */
export function publishCompletedTerminal(args: {
  completed: CompletedProgramOutput
  registration: TerminalSubscriptionRegistration
  emit: (result: unknown) => void
  sendBinary: RpcBinarySender | undefined
}): void {
  const { completed, registration, emit, sendBinary } = args
  if (registration.released) {
    return
  }
  if (!sendBinary) {
    emit({
      type: 'subscribed',
      streamId: null,
      lines: stripAnsiEscapeSequences(completed.data).split(/\r?\n/),
      truncated: completed.truncated
    })
    registration.release()
    return
  }
  const streamId = allocateTerminalSubscriptionStreamId()
  let seq = 0
  emit({
    type: 'subscribed',
    streamId,
    lines: [],
    truncated: completed.truncated,
    cols: completed.cols,
    rows: completed.rows,
    ...programExitMetadata(completed)
  })
  sendCompletedTerminalSnapshot(
    (opcode: TerminalStreamOpcode, payload: Uint8Array<ArrayBufferLike> = new Uint8Array()) => {
      sendBinary(encodeTerminalStreamFrame({ opcode, streamId, seq: seq++, payload }), {
        compressible: true
      })
    },
    completed
  )
  registration.release()
}
