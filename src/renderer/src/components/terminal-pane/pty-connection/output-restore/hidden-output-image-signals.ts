import {
  CoveredOutputSignals,
  LEAVE_SEQUENCE
} from '#shared/terminal/output/terminal-covered-output-signals'
import { isRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import type { PendingHiddenOutputRestoreChunk } from './pending-hidden-output-restore-chunk'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

// eslint-disable-next-line no-control-regex -- terminal control sequences
const OSC_SEQUENCE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g
// An image that the pane asked for came with the colors, which may be newer than these.
// eslint-disable-next-line no-control-regex -- terminal control sequences
const COLOR_SEQUENCE = /^\x1b\]0*(?:[45]|1\d|10[45]|11\d)(?!\d)/

function endsInsideEscape(text: string): boolean {
  const signals = new CoveredOutputSignals()
  signals.read(text)
  return signals.isInSequence
}

/** The clipboard writes and the like in output that was queued for the terminal and never got there. */
export function signalsOfDiscardedOutput(text: string): string {
  return (new CoveredOutputSignals().read(text).match(OSC_SEQUENCE) ?? [])
    .filter((signal) => !COLOR_SEQUENCE.test(signal))
    .join('')
}

/**
 * The pane never writes output that an image replaced, so the terminal still needs its clipboard writes and the like.
 * Returns the escape that the image ends in, as far as these signals tell. An older host left it out of its image.
 */
export function createImageSignalWriter(
  session: Pick<ConnectPanePtySession, 'transport' | 'writePtyOutputToXterm' | 'shownImageEscape'>
): (chunk: PendingHiddenOutputRestoreChunk, startSeq: number, imageSeq: number) => string {
  let pushedImage: { ptyId: string | null; endSeq: number; readThrough: number } = {
    ptyId: null,
    endSeq: 0,
    readThrough: 0
  }
  let pushedImageSignals = new CoveredOutputSignals()

  return (chunk, startSeq, imageSeq) => {
    const ptyId = session.transport.getPtyId()
    const pushedSeq = chunk.coveredThroughSeq ?? 0
    const endSeq = isRemoteRuntimePtyId(ptyId) ? Math.max(imageSeq, pushedSeq) : pushedSeq
    if (endSeq === 0 || chunk.seq === undefined) {
      return ''
    }
    if (pushedImage.ptyId !== ptyId || pushedImage.endSeq !== endSeq) {
      // Output that goes on behind the next image can finish a write that began behind the last one.
      const goesOn =
        pushedImage.ptyId === ptyId &&
        pushedImage.endSeq < endSeq &&
        pushedImage.readThrough === startSeq
      pushedImage = { ptyId, endSeq, readThrough: goesOn ? startSeq : 0 }
    }
    const readFrom = Math.max(startSeq, pushedImage.readThrough)
    const readTo = Math.min(chunk.seq, endSeq)
    if (readTo <= readFrom) {
      return ''
    }
    const rawLength = chunk.seq - startSeq
    const text = chunk.unstrippedData?.slice(-rawLength) ?? chunk.data
    const heldBefore = chunk.unstrippedData?.slice(0, -rawLength) ?? chunk.escapeBefore ?? ''
    if (startSeq > pushedImage.readThrough) {
      // Output between the two never came here, so what was read before does not go on.
      pushedImageSignals = new CoveredOutputSignals()
      pushedImageSignals.read(heldBefore)
    }
    pushedImage.readThrough = readTo
    const mapsToSeq = rawLength === text.length
    const covered = mapsToSeq
      ? text.slice(readFrom - startSeq, readTo - startSeq)
      : readTo === chunk.seq
        ? text
        : ''
    // The byte observers saw the whole chunk; only the terminal's own handlers did not.
    const signals = pushedImageSignals.read(covered).match(OSC_SEQUENCE) ?? []
    let output = signals
      .filter((signal) => endSeq === pushedSeq || !COLOR_SEQUENCE.test(signal))
      .join('')
    const { tail, isPushed } = session.shownImageEscape
    if (output) {
      output = `${LEAVE_SEQUENCE}${output}${tail}`
    }
    // An image that the pane asked for came with its escape. One that starts in this chunk is cut with the chunk.
    const isCutWithChunk = chunk.seq > endSeq && endsInsideEscape(heldBefore + covered)
    if (output) {
      session.writePtyOutputToXterm(output, true)
    }
    return readTo === endSeq && (!isPushed || (!tail && !isCutWithChunk))
      ? pushedImageSignals.resumeSequence
      : ''
  }
}
