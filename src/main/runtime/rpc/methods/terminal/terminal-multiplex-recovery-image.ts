import { advancePartialEscapeTail } from '#shared/terminal/protocol/escape/terminal-partial-escape-tail'
import {
  CoveredOutputSignals,
  LEAVE_SEQUENCE,
  SPLIT_TEXT_CHARS
} from '#shared/terminal/output/terminal-covered-output-signals'
import {
  iterateTerminalOutputFrameChunks,
  type TerminalOutputFrameChunk
} from '../../terminal/terminal-output-frame-chunks'
import {
  isMultiplexStreamAttached,
  type TerminalMultiplexConnection
} from './terminal-multiplex-connection'
import type { TerminalMultiplexStream } from './terminal-stream-types'
import { releaseAckPendingHoldbackIfDrained } from './terminal-multiplex-ack-window'
import {
  cutFrameAtSnapshot,
  escapeTailFrames,
  markYieldedQueriesDiscardedInFrames,
  outputFrameText,
  oweQueriesBehindImage,
  replaySnapshotCoveredQueries
} from './terminal-multiplex-yielded-queries'

const RECOVERY_REPEAT_MAX_DELAY_MS = 1_600

/** The last recovery image sent; a daemon's image can show output that has yet to reach this process. */
export type SentRecoveryImage = {
  seq: number
  pendingEscapeTailAnsi?: string
  /** The numbering `seq` was taken in, read before the image was asked for. */
  numbering: number
  signals: CoveredOutputSignals
  /** Something went out behind the image, so output past it needs the escape and text that the image ends in again. */
  needsResume?: boolean
  /** How much more output can hold the end of text that the image splits. */
  splitTextChars: number
}

/** The image is current through all output that reached this process, or ahead of it. */
export function sentImage(
  connection: TerminalMultiplexConnection,
  stream: TerminalMultiplexStream,
  image: Omit<SentRecoveryImage, 'signals' | 'splitTextChars'>
): SentRecoveryImage {
  const { escapeTails } = connection.runtime.parts.output
  return {
    ...image,
    signals: new CoveredOutputSignals(escapeTails.tailOf(stream.ptyId)),
    splitTextChars: 0
  }
}

/** The part of newly arrived output that the last recovery image does not show, or null when it shows all of it. */
export function takeOutputAfterRecoveryImage(
  connection: TerminalMultiplexConnection,
  stream: TerminalMultiplexStream,
  frame: TerminalOutputFrameChunk
): TerminalOutputFrameChunk | null {
  const image = stream.recoveryImage
  if (!image || typeof frame.seq !== 'number') {
    return frame
  }
  const startSeq = frame.seq - frame.displayLength
  if (startSeq > image.seq || (startSeq === image.seq && !image.needsResume)) {
    sendSignals(connection, stream, splitTextSignals(image, frame))
    return frame
  }
  if (
    image.numbering !== connection.runtime.parts.output.outputSequences.numberingOf(stream.ptyId)
  ) {
    // New output now has the numbers of output that never arrived. The viewer skips those too, until a new image.
    stream.recoveryImage = null
    stream.ackPendingOutputOverflowed = true
    stream.ackRecoveryImageOutdated = true
    void connection.sendAckRecoverySnapshot(stream)
    return frame
  }
  const isShown = startSeq < image.seq && frame.seq <= image.seq
  if (isShown || frame.opcode === undefined) {
    oweQueriesBehindImage(stream, startSeq, Math.min(frame.seq, image.seq))
  }
  if (isShown) {
    markYieldedQueriesDiscardedInFrames(stream, [frame])
  }
  const { covered, rest } = isShown
    ? { covered: outputFrameText(frame), rest: null }
    : cutFrameAtSnapshot(stream, frame, image.seq)
  const signals = image.signals.read(covered)
  sendSignals(connection, stream, signals)
  if (covered) {
    image.needsResume = true
    image.splitTextChars = SPLIT_TEXT_CHARS
    // The viewer has shown nothing past the image yet, so it can still answer from the image.
    replaySnapshotCoveredQueries(connection, stream, [], image.seq, image.pendingEscapeTailAnsi)
  }
  if (rest && image.needsResume) {
    image.needsResume = false
    const tail = image.signals.openSequence || image.pendingEscapeTailAnsi
    sendSignals(connection, stream, splitTextSignals(image, rest))
    for (const tailFrame of tail ? escapeTailFrames(`${LEAVE_SEQUENCE}${tail}`) : []) {
      connection.queueOrSendOutput(stream, tailFrame)
    }
  }
  return rest
}

function signalFrames(data: string): TerminalOutputFrameChunk[] {
  // Without a position they pass the viewer's cutoff. They must not land in the escape that the image ends in.
  return [...iterateTerminalOutputFrameChunks(`${LEAVE_SEQUENCE}${data}`, undefined, 'text')].map(
    (frame) => ({
      ...frame,
      isSignals: true
    })
  )
}

/** Text the app acts on that began in the image and ends in the output after it. */
function splitTextSignals(image: SentRecoveryImage, output: TerminalOutputFrameChunk): string {
  if (image.splitTextChars === 0 || output.seq === undefined) {
    return ''
  }
  const text = outputFrameText(output)
  image.splitTextChars = Math.max(0, image.splitTextChars - text.length)
  return image.signals.readSplitText(text)
}

function sendSignals(
  connection: TerminalMultiplexConnection,
  stream: TerminalMultiplexStream,
  signals: string
): void {
  for (const frame of signals ? signalFrames(signals) : []) {
    connection.queueOrSendOutput(stream, frame)
  }
}

/** What the output before `seq` ends in, as far as it is known. */
function outputEndAt(
  stream: TerminalMultiplexStream,
  seq: number
): { escapeTail: string; text: string } {
  const { outputBeforeQueue } = stream
  return outputBeforeQueue?.seq === seq ? outputBeforeQueue : { escapeTail: '', text: '' }
}

/** The output that is sent or queued next continues an image. */
export function noteImageBeforeQueue(
  stream: TerminalMultiplexStream,
  { seq, pendingEscapeTailAnsi }: SentRecoveryImage
): void {
  if (seq > (stream.outputBeforeQueue?.seq ?? -1)) {
    stream.outputBeforeQueue = { seq, escapeTail: pendingEscapeTailAnsi ?? '', text: '' }
  }
}

export function noteOutputBeforeQueue(
  stream: TerminalMultiplexStream,
  frame: TerminalOutputFrameChunk
): void {
  if (typeof frame.seq !== 'number') {
    return
  }
  const before = outputEndAt(stream, frame.seq - frame.displayLength)
  const text = outputFrameText(frame)
  stream.outputBeforeQueue = {
    seq: frame.seq,
    escapeTail: advancePartialEscapeTail(before.escapeTail, text),
    text: (before.text + text).slice(-SPLIT_TEXT_CHARS)
  }
}

/**
 * Output still queued that a snapshot already shows would be drawn twice, or dropped by the viewer with its queries.
 * Its signals stay. Returns the escape tail that must precede the output past the snapshot.
 */
export function dropQueuedOutputShownBySnapshot(
  connection: TerminalMultiplexConnection,
  stream: TerminalMultiplexStream,
  image: SentRecoveryImage
): string | undefined {
  const isCovered = (chunk: TerminalOutputFrameChunk): boolean =>
    typeof chunk.seq === 'number' && chunk.seq <= image.seq
  markYieldedQueriesDiscardedInFrames(stream, stream.ackPendingOutput.filter(isCovered))
  const first = stream.ackPendingOutput.find(({ seq }) => seq !== undefined)
  const before = first && outputEndAt(stream, first.seq! - first.displayLength)
  const scan = new CoveredOutputSignals(before?.escapeTail, before?.text)
  const kept = stream.ackPendingOutput.filter(({ isSignals }) => isSignals)
  const retained: TerminalOutputFrameChunk[] = []
  let signals = ''
  let lastCovered: TerminalOutputFrameChunk | undefined
  for (const chunk of stream.ackPendingOutput) {
    if (isCovered(chunk)) {
      signals += scan.read(outputFrameText(chunk))
      lastCovered = chunk
    } else if (!chunk.isSignals) {
      const { covered, rest } = cutFrameAtSnapshot(stream, chunk, image.seq)
      signals += covered && scan.read(covered)
      lastCovered = covered ? chunk : lastCovered
      retained.push(rest)
    }
  }
  const { outputSequences } = connection.runtime.parts.output
  const isOutputNext = lastCovered !== undefined && retained.length > 0
  const { isInSequence, openSequence } = scan
  if (isOutputNext || lastCovered?.seq === outputSequences.of(stream.ptyId)) {
    // The output after the queue continues where this scan ends.
    image.signals = scan
    image.splitTextChars = SPLIT_TEXT_CHARS
    signals += retained.map((chunk) => splitTextSignals(image, chunk)).join('')
  }
  if (signals || (isOutputNext && (isInSequence || before?.escapeTail))) {
    kept.push(...signalFrames(signals))
  }
  stream.ackPendingOutput = [...kept, ...retained]
  stream.ackPendingOutputBytes = stream.ackPendingOutput.reduce(
    (total, chunk) => total + chunk.bytes.byteLength,
    0
  )
  releaseAckPendingHoldbackIfDrained(connection, stream)
  noteImageBeforeQueue(stream, image)
  return (isOutputNext && openSequence) || image.pendingEscapeTailAnsi
}

/**
 * Output lost behind the image just sent holds everything after it for one more image, so none goes out past the gap.
 * The queue keeps its cap meanwhile, and an exit, a pause or a detach ends the wait.
 */
export function holdOutputLostAfterSnapshot(
  connection: TerminalMultiplexConnection,
  stream: TerminalMultiplexStream,
  snapshotSeq: number
): boolean {
  if (stream.droppedThroughSeq <= snapshotSeq) {
    stream.droppedThroughSeq = 0
    stream.recoveryRepeats = 0
    return false
  }
  stream.recoveryRepeats += 1
  if (stream.recoveryRepeats > 1) {
    // Nothing is in flight whose ACK could pace these images, so a slow link would queue them without bound.
    stream.recoveryRepeatTimer = setTimeout(
      () => {
        stream.recoveryRepeatTimer = undefined
        if (isMultiplexStreamAttached(connection, stream)) {
          connection.flushAckPendingOutput(stream)
        }
      },
      Math.min(RECOVERY_REPEAT_MAX_DELAY_MS, 25 * 2 ** stream.recoveryRepeats)
    )
    stream.recoveryRepeatTimer.unref?.()
  }
  return true
}
