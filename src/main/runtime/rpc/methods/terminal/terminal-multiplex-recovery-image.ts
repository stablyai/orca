import { ownRetainedString } from '#shared/text/own-retained-string'
import { advanceWholeEscapeTail } from '#shared/terminal/protocol/escape/terminal-partial-escape-tail'
import {
  CoveredOutputSignals,
  LEAVE_SEQUENCE
} from '#shared/terminal/output/terminal-covered-output-signals'
import {
  standInOutputFrame,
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
  escapeTailFrame,
  markYieldedQueriesDiscardedInFrames,
  outputFrameText,
  oweQueriesBehindImage,
  queryReplayFrames
} from './terminal-multiplex-yielded-queries'

const RECOVERY_REPEAT_MAX_DELAY_MS = 1_600
// A frame larger than the viewer's window would never go out, and a control character takes six bytes as JSON.
const SIGNAL_FRAME_CHARS = 16 * 1024
// oxlint-disable-next-line no-control-regex -- terminal control sequences
const SEQUENCE_BORDER = /\x07|\x1b(?!\\)/g

/** The last recovery image sent; a daemon's image can show output that has yet to reach this process. */
export type SentRecoveryImage = {
  seq: number
  pendingEscapeTailAnsi?: string
  /** The numbering `seq` was taken in, read before the image was asked for. */
  numbering: number
  /** Reads the output that the image shows, so far up to `seq`. Counts until output past the image goes out. */
  covered: { seq: number; signals: CoveredOutputSignals }
  /** Something went out behind the image, so output past it needs the escape that the image ends in again. */
  needsResume?: boolean
  /** The viewer itself skips output that a later image shows, but not what its first image shows. */
  isFirst?: boolean
}

/** Images can come from sources that are not equally far, and one behind what the viewer has would leave a hole. */
export async function takeImageNotBehind<T extends { seq?: number } | null | undefined>(
  take: () => Promise<T>,
  readSent: () => { seq: number; numbering: number } | null | undefined,
  numbering: number
): Promise<T> {
  let image = await take()
  for (let retry = 0; retry < 2; retry += 1) {
    const sent = readSent()
    if (sent?.numbering !== numbering || (image?.seq ?? sent.seq) >= sent.seq) {
      break
    }
    image = await take()
  }
  return image
}

/** Notes an image that is current through all output that reached this process, or ahead of it. */
export function noteSentImage(
  connection: TerminalMultiplexConnection,
  stream: TerminalMultiplexStream,
  image: Omit<SentRecoveryImage, 'covered'>
): void {
  if (!stream.readsCoveredOutput) {
    return
  }
  const received = receivedEscapeTail(connection, stream)
  const receivedSeq = connection.runtime.parts.output.outputSequences.of(stream.ptyId)
  const { recoveryImage: before, outputBeforeQueue: sent } = stream
  let covered = { seq: receivedSeq, signals: new CoveredOutputSignals(received) }
  // Output that has arrived can still wait for an answer to be sent.
  if (before?.numbering === image.numbering && (sent?.seq ?? 0) <= before.seq) {
    covered = before.covered
  } else if (sent && sent.seq < receivedSeq) {
    covered = { seq: sent.seq, signals: new CoveredOutputSignals(sent.escapeTail) }
  }
  stream.recoveryImage = {
    ...image,
    covered,
    // The image makes the viewer drop the start of a string whose end it cuts in half.
    needsResume: image.seq === receivedSeq && isHalfEndedString(received)
  }
  if (image.isFirst) {
    noteImageBeforeQueue(stream, stream.recoveryImage)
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
  const queries =
    isShown || frame.opcode === undefined
      ? oweQueriesBehindImage(stream, startSeq, Math.min(frame.seq, image.seq))
      : []
  if (isShown) {
    markYieldedQueriesDiscardedInFrames(stream, [frame])
  }
  const { covered, rest } = isShown
    ? { covered: outputFrameText(frame), rest: null }
    : cutFrameAtSnapshot(stream, frame, image.seq)
  if (covered) {
    if (image.covered.seq !== startSeq) {
      // Output between the two was lost.
      image.covered.signals = new CoveredOutputSignals()
    }
    image.covered.seq = Math.min(frame.seq, image.seq)
    const { signals } = image.covered
    // The rest brings the text along; what the viewer would drop itself never reached its text detectors either.
    let coveredOutput = !rest && image.isFirst ? covered : ''
    let readTo = 0
    // Each answer depends on the modes and colors set before its query. The viewer has shown nothing past the image yet.
    for (const query of queries) {
      const end = frame.opcode === undefined ? query.seq - startSeq : covered.length
      sendSignals(connection, stream, signals.read(covered.slice(readTo, end)), coveredOutput)
      coveredOutput = ''
      readTo = end
      for (const replay of queryReplayFrames(stream, [query], image.pendingEscapeTailAnsi, false)) {
        connection.queueOrSendOutput(stream, replay)
      }
    }
    sendSignals(connection, stream, signals.read(covered.slice(readTo)), coveredOutput)
    image.needsResume = true
  }
  if (rest && image.needsResume) {
    image.needsResume = false
    const tail = image.covered.signals.openSequence || image.pendingEscapeTailAnsi
    if (tail) {
      connection.queueOrSendOutput(stream, escapeTailFrame(stream, tail, LEAVE_SEQUENCE))
    }
  }
  return rest
}

/** Cuts signals into pieces, between whole sequences. */
function* splitSignals(signals: string): Generator<string> {
  let start = 0
  while (start < signals.length) {
    SEQUENCE_BORDER.lastIndex = start + SIGNAL_FRAME_CHARS
    const border = SEQUENCE_BORDER.exec(signals)
    const end = border ? border.index + (border[0] === '\x07' ? 1 : 0) : signals.length
    yield signals.slice(start, end)
    start = end
  }
}

function signalFrames(signals: string, coveredOutput = ''): TerminalOutputFrameChunk[] {
  // Large signals and the replaced text together could be too large as well.
  const isTogether = !coveredOutput || signals.length <= SIGNAL_FRAME_CHARS
  const [first = '', ...more] = isTogether ? splitSignals(signals) : ['', ...splitSignals(signals)]
  const frames = [
    standInOutputFrame(first, coveredOutput),
    ...more.map((data) => standInOutputFrame(data))
  ]
  // Without a position they pass the viewer's cutoff.
  return frames.map((frame) => ({ ...frame, isSignals: true }))
}

function sendSignals(
  connection: TerminalMultiplexConnection,
  stream: TerminalMultiplexStream,
  signals: string,
  coveredOutput = ''
): void {
  if (signals || coveredOutput) {
    // Signals must not land in the escape that the image ends in.
    const data = signals && `${LEAVE_SEQUENCE}${signals}`
    for (const frame of signalFrames(data, coveredOutput)) {
      connection.queueOrSendOutput(stream, frame)
    }
  }
}

/** The escape that the output before `seq` ends in, as far as it is known. */
function escapeTailAt(stream: TerminalMultiplexStream, seq: number): string {
  const { outputBeforeQueue } = stream
  return outputBeforeQueue?.seq === seq ? outputBeforeQueue.escapeTail : ''
}

export function isHalfEndedString(tail: string): boolean {
  return tail.length > 1 && tail.endsWith('\x1b')
}

/** A scan of the screen or of one block keeps only an ESC of a string that is about to end. */
function withOpenString(stream: TerminalMultiplexStream, tail: string, seq: number): string {
  return tail === '\x1b' ? escapeTailAt(stream, seq) || tail : tail
}

/** The escape that a requested image ends in, with the string before it when the viewer has that already. */
export function requestedImageEscapeTail(
  stream: TerminalMultiplexStream,
  image: { seq?: number; pendingEscapeTailAnsi?: string } | null | undefined
): string | undefined {
  const { seq, pendingEscapeTailAnsi } = image ?? {}
  return stream.readsCoveredOutput && pendingEscapeTailAnsi && seq !== undefined
    ? withOpenString(stream, pendingEscapeTailAnsi, seq)
    : pendingEscapeTailAnsi
}

/** The escape that all output so far ends in. */
export function receivedEscapeTail(
  { runtime }: TerminalMultiplexConnection,
  stream: TerminalMultiplexStream
): string {
  const { escapeTails, outputSequences } = runtime.parts.output
  const { ptyId, recoveryImage } = stream
  const tail = escapeTails.tailOf(ptyId)
  const seq = outputSequences.of(ptyId)
  // That image shows all output so far, so its scan read it.
  const isRead =
    recoveryImage?.covered.seq === seq &&
    recoveryImage.numbering === outputSequences.numberingOf(ptyId)
  return isRead && tail === '\x1b'
    ? recoveryImage.covered.signals.openSequence || tail
    : withOpenString(stream, tail, seq)
}

/** The output that is sent or queued next continues an image. */
function noteImageBeforeQueue(
  stream: TerminalMultiplexStream,
  { seq, pendingEscapeTailAnsi }: SentRecoveryImage
): void {
  if (seq > (stream.outputBeforeQueue?.seq ?? -1)) {
    stream.outputBeforeQueue = { seq, escapeTail: pendingEscapeTailAnsi ?? '' }
  }
}

export function noteOutputBeforeQueue(
  stream: TerminalMultiplexStream,
  frame: TerminalOutputFrameChunk
): void {
  if (typeof frame.seq !== 'number' || !stream.readsCoveredOutput) {
    return
  }
  const before = escapeTailAt(stream, frame.seq - frame.displayLength)
  stream.outputBeforeQueue = {
    seq: frame.seq,
    escapeTail: ownRetainedString(advanceWholeEscapeTail(before, outputFrameText(frame)))
  }
}

/**
 * Output still queued that a snapshot already shows would be drawn twice, or dropped by the viewer with its queries.
 * Its signals stay. Returns the escape tail that must precede the output past the snapshot.
 */
export function dropQueuedOutputShownBySnapshot(
  connection: TerminalMultiplexConnection,
  stream: TerminalMultiplexStream,
  snapshotSeq: number
): string | undefined {
  const isCovered = (chunk: TerminalOutputFrameChunk): boolean =>
    typeof chunk.seq === 'number' && chunk.seq <= snapshotSeq
  markYieldedQueriesDiscardedInFrames(stream, stream.ackPendingOutput.filter(isCovered))
  const image = stream.recoveryImage
  if (!image) {
    replaceQueue(
      connection,
      stream,
      stream.ackPendingOutput.filter((chunk) => !isCovered(chunk))
    )
    return undefined
  }
  const firstIndex = stream.ackPendingOutput.findIndex(({ seq }) => seq !== undefined)
  const first = stream.ackPendingOutput[firstIndex]
  // An escape queued before the output goes with the queue, so the viewer has not got it.
  const queuedTail = stream.ackPendingOutput
    .slice(0, Math.max(firstIndex, 0))
    .findLast(({ replayedEscapeTail }) => replayedEscapeTail !== undefined)?.replayedEscapeTail
  const before = first && (queuedTail || escapeTailAt(stream, first.seq! - first.displayLength))
  const scan = new CoveredOutputSignals(before)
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
  const cutsString = !!before && isHalfEndedString(before)
  // Replayed queries have no position.
  const hasOutputNext = retained.some(({ seq }) => seq !== undefined)
  const isOutputNext = (lastCovered !== undefined || cutsString) && hasOutputNext
  const { isInSequence, openSequence } = scan
  if (hasOutputNext || lastCovered) {
    // The output after the queue continues where this scan ends.
    image.covered = { seq: Math.min(lastCovered?.seq ?? image.seq, image.seq), signals: scan }
    image.needsResume ||= !hasOutputNext && isHalfEndedString(openSequence)
  }
  if (signals || (isOutputNext && (isInSequence || before))) {
    kept.push(...signalFrames(`${LEAVE_SEQUENCE}${signals}`))
  }
  replaceQueue(connection, stream, [...kept, ...retained])
  noteImageBeforeQueue(stream, image)
  return (isOutputNext && openSequence) || image.pendingEscapeTailAnsi
}

function replaceQueue(
  connection: TerminalMultiplexConnection,
  stream: TerminalMultiplexStream,
  queue: TerminalOutputFrameChunk[]
): void {
  stream.ackPendingOutput = queue
  stream.ackPendingOutputBytes = queue.reduce((total, chunk) => total + chunk.bytes.byteLength, 0)
  releaseAckPendingHoldbackIfDrained(connection, stream)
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
