import {
  CoveredOutputSignals,
  LEAVE_SEQUENCE
} from '#shared/terminal/output/terminal-covered-output-signals'
import type { PendingHiddenOutputRestoreChunk } from './pending-hidden-output-restore-chunk'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

// eslint-disable-next-line no-control-regex -- terminal control sequences
const OSC_SEQUENCE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g

function endsInsideEscape(text: string): boolean {
  const signals = new CoveredOutputSignals()
  signals.read(text)
  return signals.isInSequence
}

/** The pane never writes output that a pushed image replaced, so the terminal still needs its clipboard writes and the like. */
export function createPushedImageSignalWriter(
  session: Pick<ConnectPanePtySession, 'transport' | 'writePtyOutputToXterm' | 'shownImageEscape'>
): (chunk: PendingHiddenOutputRestoreChunk, startSeq: number) => void {
  let pushedImage: { ptyId: string | null; endSeq: number; readThrough: number } = {
    ptyId: null,
    endSeq: 0,
    readThrough: 0
  }
  let pushedImageSignals = new CoveredOutputSignals()

  return (chunk, startSeq) => {
    const endSeq = chunk.coveredThroughSeq
    if (endSeq === undefined || chunk.seq === undefined) {
      return
    }
    const ptyId = session.transport.getPtyId()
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
      return
    }
    const rawLength = chunk.seq - startSeq
    const text = chunk.unstrippedData?.slice(-rawLength) ?? chunk.data
    const heldBefore = chunk.unstrippedData?.slice(0, -rawLength) ?? ''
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
    let output = pushedImageSignals.read(covered).match(OSC_SEQUENCE)?.join('') ?? ''
    const { tail, isPushed } = session.shownImageEscape
    if (output) {
      output = `${LEAVE_SEQUENCE}${output}${tail}`
    }
    // An image that the pane asked for came with its escape. One that starts in this chunk is cut with the chunk.
    const isCutWithChunk = chunk.seq > endSeq && endsInsideEscape(heldBefore + covered)
    if (readTo === endSeq && isPushed && !tail && !isCutWithChunk) {
      output += pushedImageSignals.resumeSequence
    }
    if (output) {
      session.writePtyOutputToXterm(output, true)
    }
  }
}
