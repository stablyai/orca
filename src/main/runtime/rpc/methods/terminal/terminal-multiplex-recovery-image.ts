import type { UnreadTerminalOutput } from '#shared/terminal/output/unread-terminal-output'
import { LEAVE_SEQUENCE } from '#shared/terminal/output/terminal-covered-output-signals'
import {
  cutOutputFrame,
  standInOutputFrame,
  type TerminalOutputFrameChunk
} from '../../terminal/terminal-output-frame-chunks'
import type { TerminalMultiplexConnection } from './terminal-multiplex-connection'
import type { TerminalMultiplexStream } from './terminal-stream-types'
import { releaseAckPendingHoldbackIfDrained } from './terminal-multiplex-ack-window'
import {
  markYieldedQueriesDiscardedInFrames,
  takeOwedQueries
} from './terminal-multiplex-yielded-queries'

export const MAX_IMAGE_RETRIES = 2
// A frame larger than the viewer's window would never go out, and a control character takes six bytes as JSON.
const SIGNAL_FRAME_CHARS = 16 * 1024
// Images can follow each other faster than a full window takes what they replaced.
const MAX_STAND_IN_BYTES = 256 * 1024
// oxlint-disable-next-line no-control-regex -- terminal control sequences
const SEQUENCE_BORDER = /\x07|\x1b(?!\\)/g

/** The last image sent other than an answer; a daemon's image can show output that has yet to reach this process. */
export type SentRecoveryImage = {
  seq: number
  /** The numbering `seq` was taken in, read before the image was asked for. */
  numbering: number
  /** The viewer itself skips output that a later image shows, but not what its first image shows. */
  isFirst?: boolean
}

/**
 * Images can come from sources that are not equally far, and one behind what the viewer has would leave a hole. Check
 * right before sending, as another image or output can go out meanwhile.
 */
export function isBehindSentOutput(
  stream: TerminalMultiplexStream,
  numbering: number,
  image: { seq?: number } | null | undefined,
  /** The viewer keeps the output behind an answer by itself. */
  isAnswer = false
): boolean {
  const { recoveryImage, answeredImage, unreadOutput } = stream
  const sentImages = isAnswer ? [recoveryImage] : [recoveryImage, answeredImage]
  const seq = image?.seq ?? Infinity
  return (
    sentImages.some((sent) => sent?.numbering === numbering && sent.seq > seq) ||
    (!isAnswer && unreadOutput !== null && unreadOutput.reader.settledSeq > seq)
  )
}

// Enough for a full log. A fast flood adds to it in every turn, and its image must not wait for the end of that.
const MAX_TURNS_READ_AHEAD = 12
// Plain text is read in no time, and each turn of a flood is long, so a turn is measured in time and not in text.
const MAX_MS_READ_AHEAD_IN_TURN = 2
let lastRead = Promise.resolve()

/** Reads what the image replaces ahead, a little in each turn of the event loop for all viewers that fell behind. */
export function takeImageAndReadAhead<T>(
  { unreadOutput }: { unreadOutput: { output: UnreadTerminalOutput } | null },
  takeImage: () => Promise<T>
): Promise<T> {
  // An older app has nothing to read ahead, and its image goes out at the same moment as ever.
  return unreadOutput ? readAhead(unreadOutput.output, takeImage()) : takeImage()
}

async function readAhead<T>(output: UnreadTerminalOutput, taken: Promise<T>): Promise<T> {
  const image = await taken
  // A viewer that is nearly up to date does not queue behind those that are flooded.
  let hasMore = !output.isShort
  for (let turn = 0; hasMore && turn < MAX_TURNS_READ_AHEAD; turn += 1) {
    lastRead = lastRead.then(() => new Promise((resolve) => setImmediate(resolve)))
    await lastRead
    const end = performance.now() + MAX_MS_READ_AHEAD_IN_TURN
    do {
      hasMore = output.readAhead()
    } while (hasMore && performance.now() < end)
  }
  return image
}

/** An image replaces the output still queued up to its end. What that output says besides its text goes out behind it. */
export function continueBehindImage(
  connection: TerminalMultiplexConnection,
  stream: TerminalMultiplexStream,
  { pendingEscapeTailAnsi, ...image }: SentRecoveryImage & { pendingEscapeTailAnsi?: string }
): void {
  const standIns = stream.ackPendingOutput.filter(({ isStandIn }) => isStandIn)
  const covered: TerminalOutputFrameChunk[] = []
  const retained: TerminalOutputFrameChunk[] = []
  for (const frame of stream.ackPendingOutput) {
    const rest = cutFrameAtImage(frame, image.seq)
    if (rest !== frame) {
      covered.push({ ...frame, seq: Math.min(frame.seq!, image.seq) })
    }
    if (rest && !frame.isStandIn && !frame.replayedEscapeTail) {
      retained.push(rest)
    }
  }
  markYieldedQueriesDiscardedInFrames(stream, covered)
  stream.recoveryImage = image
  stream.owesImage = false
  stream.openEscape = standIns.length > 0 ? '' : (pendingEscapeTailAnsi ?? '')
  standIns.push(...takeStandIns(connection, stream, image.seq))
  const next = retained.find(({ seq }) => seq !== undefined)
  const escape = next && takeEscapeBefore(stream, next)
  const queue = [...standIns, ...(escape ? [escape] : []), ...retained]
  stream.ackPendingOutput = queue
  stream.ackPendingOutputBytes = queue.reduce((total, chunk) => total + chunk.bytes.byteLength, 0)
  boundStandIns(stream)
  releaseAckPendingHoldbackIfDrained(connection, stream)
}

/** The viewer cuts the output behind an answer itself, so all of it goes out. */
export function continueBehindAnswer(
  connection: TerminalMultiplexConnection,
  stream: TerminalMultiplexStream,
  seq = Infinity
): void {
  if (stream.recoveryImage?.isFirst && seq < stream.recoveryImage.seq) {
    // The viewer now shows this older image, so it needs the output between the two.
    stream.recoveryImage = null
  }
  if (stream.droppedThroughSeq > 0 && !stream.outputPaused) {
    // Output behind the lost part must wait: only a recovery image shows that part to every viewer.
    stream.ackPendingOutputOverflowed = true
    connection.flushAckPendingOutput(stream)
  }
}

const QUIET_OUTPUT_MS = 30

/** In a flood the next image lacks the end again, so only output that stopped is worth an image without history. */
export function canShowEndAtOnce(
  { runtime }: TerminalMultiplexConnection,
  { ptyId, lastOutputAt }: TerminalMultiplexStream
): boolean {
  return (
    performance.now() - lastOutputAt >= QUIET_OUTPUT_MS &&
    !runtime.parts.screens.prefersProviderSnapshot(ptyId)
  )
}

/** The viewer got the output up to `seq`, or never will. */
export function settleOutput(stream: TerminalMultiplexStream, seq: number | undefined): void {
  if (seq !== undefined && stream.unreadOutput) {
    stream.unreadOutput.output.settle(stream.unreadOutput.reader, seq)
  }
}

/** The part of newly arrived output that the last image does not show, or null when it shows all of it. */
export function takeOutputAfterRecoveryImage(
  connection: TerminalMultiplexConnection,
  stream: TerminalMultiplexStream,
  frame: TerminalOutputFrameChunk
): TerminalOutputFrameChunk | null {
  if (typeof frame.seq !== 'number' || !stream.unreadOutput) {
    return frame
  }
  const image = stream.recoveryImage
  const startSeq = frame.seq - frame.displayLength
  let rest: TerminalOutputFrameChunk | null = frame
  if (image && startSeq < image.seq) {
    if (
      image.numbering !== connection.runtime.parts.output.outputSequences.numberingOf(stream.ptyId)
    ) {
      // New output now has the numbers of output that never arrived. The viewer skips those too, until a new image.
      stream.recoveryImage = null
      stream.openEscape = undefined
      stream.ackPendingOutputOverflowed = true
      stream.ackRecoveryImageOutdated = true
      void connection.sendAckRecoverySnapshot(stream)
      return frame
    }
    rest = cutFrameAtImage(frame, image.seq)
    // The rest brings the text along; what the viewer would drop itself never reached its text detectors either.
    const text = !rest && image.isFirst ? readOutputFrame(frame).data : ''
    const standIns = takeStandIns(connection, stream, Math.min(frame.seq, image.seq), text)
    for (const standIn of standIns) {
      connection.queueOrSendOutput(stream, standIn)
    }
  }
  const escape = rest && takeEscapeBefore(stream, rest)
  if (escape) {
    connection.queueOrSendOutput(stream, escape)
  }
  return rest
}

/** The signals and queries up to `seq` that the viewer has yet to get. It has them from now on. */
function takeStandIns(
  { runtime }: TerminalMultiplexConnection,
  stream: TerminalMultiplexStream,
  seq: number,
  coveredOutput = ''
): TerminalOutputFrameChunk[] {
  const { unreadOutput: unread } = stream
  if (!unread) {
    return []
  }
  const { reader, output } = unread
  // The rest of what the image shows has yet to arrive.
  const endSeq = Math.min(seq, runtime.parts.output.outputSequences.of(stream.ptyId))
  const frames = coveredOutput ? [standInOutputFrame('', coveredOutput)] : []
  if (endSeq > reader.settledSeq) {
    const queries = takeOwedQueries(stream, reader.settledSeq, endSeq)
    const scan = output.readFor(reader)
    // Each answer depends on the modes and colors set before its query.
    for (const query of queries) {
      frames.push(...signalFrames(scan.readTo(query.seq)))
      frames.push({ ...standInOutputFrame(LEAVE_SEQUENCE + query.data), replayedQuery: query })
    }
    frames.push(...signalFrames(scan.readTo(endSeq)))
    output.settle(reader, endSeq)
  }
  if (frames.some(({ displayLength }) => displayLength > 0)) {
    stream.openEscape = ''
  }
  // Without a position they pass the viewer's cutoff.
  return frames.map((frame) => ({ ...frame, isStandIn: true }))
}

function signalFrames(signals: string): TerminalOutputFrameChunk[] {
  const frames: TerminalOutputFrameChunk[] = []
  for (let start = 0; start < signals.length;) {
    // Between whole sequences.
    SEQUENCE_BORDER.lastIndex = start + SIGNAL_FRAME_CHARS
    const border = SEQUENCE_BORDER.exec(signals)
    const end = border ? border.index + (border[0] === '\x07' ? 1 : 0) : signals.length
    // They must not land in the escape that an image ends in.
    frames.push(standInOutputFrame(LEAVE_SEQUENCE + signals.slice(start, end)))
    start = end
  }
  return frames
}

/** Behind an image or a stand-in, output that goes on inside an escape needs the start of it. */
function takeEscapeBefore(
  stream: TerminalMultiplexStream,
  { seq, displayLength }: TerminalOutputFrameChunk
): TerminalOutputFrameChunk | null {
  const { openEscape, unreadOutput } = stream
  if (openEscape === undefined || !unreadOutput || seq === undefined) {
    return null
  }
  stream.openEscape = undefined
  const { output, reader } = unreadOutput
  const escape = output.openEscapeAt(Math.max(reader.settledSeq, seq - displayLength))
  if (escape === openEscape) {
    return null
  }
  return { ...standInOutputFrame(LEAVE_SEQUENCE + escape), replayedEscapeTail: true }
}

/** Overflow drops output that an image will show, but not what no image shows, nor the escape that the rest starts in. */
export function keepStandIns(
  stream: TerminalMultiplexStream,
  dropped: readonly TerminalOutputFrameChunk[]
): void {
  const last = dropped.at(-1)
  const kept = dropped.filter(
    (frame) => frame.isStandIn || (frame === last && frame.replayedEscapeTail)
  )
  stream.ackPendingOutput.unshift(...kept)
  for (const { bytes } of kept) {
    stream.ackPendingOutputBytes += bytes.byteLength
  }
  boundStandIns(stream)
}

function boundStandIns(stream: TerminalMultiplexStream): void {
  const queue = stream.ackPendingOutput
  let bytes = 0
  for (const frame of queue) {
    bytes += frame.isStandIn ? frame.bytes.byteLength : 0
  }
  while (bytes > MAX_STAND_IN_BYTES && queue[0]?.isStandIn) {
    const { byteLength } = queue.shift()!.bytes
    bytes -= byteLength
    stream.ackPendingOutputBytes -= byteLength
  }
}

function readOutputFrame(frame: TerminalOutputFrameChunk): {
  data: string
  coveredOutput?: string
} {
  // Seqs count UTF-16 units. Buffer keeps a leading byte order mark, which TextDecoder drops, shifting every position.
  const text = Buffer.from(frame.bytes).toString('utf8')
  return frame.opcode === undefined ? { data: text } : JSON.parse(text)
}

/** Cuts a held frame where the image ends, as one frame can join output from both sides; null when nothing is left. */
function cutFrameAtImage(
  frame: TerminalOutputFrameChunk,
  imageSeq: number
): TerminalOutputFrameChunk | null {
  if (typeof frame.seq !== 'number') {
    return frame
  }
  if (frame.seq <= imageSeq) {
    return null
  }
  let covered = imageSeq - (frame.seq - frame.displayLength)
  // Rewritten output (OutputSpan) has no character positions to cut at.
  if (covered <= 0 || (frame.opcode !== undefined && !frame.isCutBehindImage)) {
    return frame
  }
  const { data: text, coveredOutput = '' } = readOutputFrame(frame)
  if (/^[\ud800-\udbff][\udc00-\udfff]/.test(text.slice(covered - 1, covered + 1))) {
    // The image cannot show half a character, so the viewer still needs the whole one.
    covered -= 1
  }
  if (covered === 0) {
    return frame
  }
  return cutOutputFrame(text.slice(covered), coveredOutput + text.slice(0, covered), frame.seq)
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
    return false
  }
  // An image gets no ACK. The one for an empty frame behind it paces them, so a slow link does not queue them.
  connection.sendAckGatedOutput(stream, standInOutputFrame(''))
  stream.ackRecoveryAwaitedBytes = stream.ackInFlightBytes
  return true
}
