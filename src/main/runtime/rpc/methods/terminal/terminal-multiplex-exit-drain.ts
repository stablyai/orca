import {
  ABORT_TRUNCATED_CONTROL_STRING,
  buildSnapshotReplayPrologue,
  RESET_AFTER_BYTE_GAP
} from '../../../../../shared/terminal/protocol/input-modes/terminal-mode-reset-profiles'
import type { HeadlessTerminalBuffer } from '../../../terminal/output/headless-terminal-snapshots'
import { iterateTerminalOutputFrameChunks } from '../../terminal/terminal-output-frame-chunks'
import {
  isMultiplexStreamAttached,
  type TerminalMultiplexConnection
} from './terminal-multiplex-connection'
import type { TerminalMultiplexStream } from './terminal-stream-types'

const EXIT_DRAIN_TIMEOUT_MS = 1_000
// Local parsing work, so a busy host gets longer than an unresponsive peer.
const FINAL_SCREEN_TIMEOUT_MS = 4_000

/** Keeps an exited stream attached until its queued output is sent. */
export function beginExitDrain(
  state: TerminalMultiplexConnection,
  stream: TerminalMultiplexStream
): void {
  stream.resizeGeneration++
  stream.ackRecoveryHistoryOwed = false
  // A fallback reply after the drain could reach a new process reusing this PTY ID.
  stream.yieldedQueries = []
  if (stream.ackPendingOutputOverflowed) {
    armExitDeadline(state, stream, FINAL_SCREEN_TIMEOUT_MS)
    void queueFinalScreen(state, stream)
  } else {
    armExitDeadline(state, stream, EXIT_DRAIN_TIMEOUT_MS)
  }
}

function armExitDeadline(
  state: TerminalMultiplexConnection,
  stream: TerminalMultiplexStream,
  timeoutMs: number
): void {
  clearTimeout(stream.exitDrainTimer)
  stream.exitDrainTimer = setTimeout(() => {
    if (!isMultiplexStreamAttached(state, stream)) {
      return
    }
    // The queue is bounded and nothing follows it, so a slow or silent peer gets the rest without credit.
    for (const chunk of stream.ackPendingOutput) {
      if (!state.sendAckGatedOutput(stream, chunk, true)) {
        return
      }
    }
    state.detachStream(stream.streamId, 'exited')
  }, timeoutMs)
  stream.exitDrainTimer.unref?.()
}

/** Sent as output, not as a snapshot image: clients drop an image still replaying when the stream ends. */
async function queueFinalScreen(
  state: TerminalMultiplexConnection,
  stream: TerminalMultiplexStream
): Promise<void> {
  // Without a seq the client cannot see a gap and ask the ended PTY for a resync.
  const tail = stream.ackPendingOutput.map((chunk) => ({ ...chunk, seq: undefined }))
  stream.ackPendingOutput = []
  stream.ackPendingOutputBytes = 0
  queueUnsequencedText(stream, `${RESET_AFTER_BYTE_GAP}\r\n`)
  for (const chunk of tail) {
    queueChunk(stream, chunk)
  }
  // Null once a new process reuses this PTY ID; the queued output still goes out.
  const screen = await state.runtime.parts.screens
    .serializeMainTerminalBuffer(stream.ptyId)
    .catch(() => null)
  if (!isMultiplexStreamAttached(state, stream)) {
    return
  }
  if (screen) {
    queueUnsequencedText(stream, finalScreenRepaint(screen))
  }
  armExitDeadline(state, stream, EXIT_DRAIN_TIMEOUT_MS)
  stream.ackPendingOutputOverflowed = false
  state.flushAllAckPendingOutput()
}

function finalScreenRepaint(screen: HeadlessTerminalBuffer): string {
  const targetAlternateScreen = screen.alternateScreen === true
  const prologue = buildSnapshotReplayPrologue({
    targetAlternateScreen,
    // The lost output may have switched screens, so always switch.
    paneOnAlternateScreen: !targetAlternateScreen,
    keepScrollback: true
  })
  return ABORT_TRUNCATED_CONTROL_STRING + prologue + screen.data
}

function queueUnsequencedText(stream: TerminalMultiplexStream, text: string): void {
  for (const chunk of iterateTerminalOutputFrameChunks(text, undefined, 'text')) {
    queueChunk(stream, chunk)
  }
}

function queueChunk(
  stream: TerminalMultiplexStream,
  chunk: TerminalMultiplexStream['ackPendingOutput'][number]
): void {
  stream.ackPendingOutput.push(chunk)
  stream.ackPendingOutputBytes += chunk.bytes.byteLength
}
