import {
  encodeTerminalStreamFrame,
  type TerminalStreamOpcode
} from '../../../../../shared/terminal/stream/terminal-stream-protocol'
import { stripAnsiEscapeSequences } from '../../../../../shared/terminal/protocol/escape/ansi-escape-sequences'
import type { AgentSignInOutput } from '../../../../../shared/agent-session/lifecycle/launch/agent-sign-in-contract'
import { sendSnapshotFrames } from './terminal-snapshot-publication'
import { allocateTerminalSubscriptionStreamId } from './terminal-subscription-stream-id'
import type { TerminalSubscriptionRegistration } from './terminal-subscription-registration'
import type { RpcBinarySender } from '../../transports/rpc-binary-sender'

/** A finished program pane has no stream: its kept last screen goes out as the one snapshot a live
 *  subscribe would send first, then `end`, so viewers paint it the way they paint any snapshot. */
export function publishCompletedTerminal(args: {
  completed: AgentSignInOutput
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
    rows: completed.rows
  })
  sendSnapshotFrames(
    (opcode: TerminalStreamOpcode, payload: Uint8Array<ArrayBufferLike> = new Uint8Array()) => {
      sendBinary(encodeTerminalStreamFrame({ opcode, streamId, seq: seq++, payload }), {
        compressible: true
      })
    },
    {
      kind: 'scrollback',
      cols: completed.cols,
      rows: completed.rows,
      truncated: completed.truncated,
      data: completed.data
    }
  )
  registration.release()
}
