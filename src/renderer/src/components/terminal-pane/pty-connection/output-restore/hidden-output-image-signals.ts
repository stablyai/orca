import {
  CoveredOutputSignals,
  LEAVE_SEQUENCE
} from '#shared/terminal/output/terminal-covered-output-signals'
import type { PendingHiddenOutputRestoreChunk } from './pending-hidden-output-restore-chunk'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

// eslint-disable-next-line no-control-regex -- terminal control sequences
const OSC_SEQUENCE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g

/** The pane never writes output that a pushed image replaced, so the terminal still needs its clipboard writes and the like. */
export function createPushedImageSignalWriter(
  session: Pick<ConnectPanePtySession, 'transport' | 'writePtyOutputToXterm' | 'restoredSnapshot'>
): (chunk: PendingHiddenOutputRestoreChunk, startSeq: number) => void {
  let pushedImage: {
    ptyId: string | null
    endSeq: number
    readThrough: number
    owesEscapeTail: boolean
  } = {
    ptyId: null,
    endSeq: 0,
    readThrough: 0,
    owesEscapeTail: false
  }
  let pushedImageSignals = new CoveredOutputSignals()

  return (chunk, startSeq) => {
    const endSeq = chunk.coveredThroughSeq
    if (endSeq === undefined || chunk.seq === undefined) {
      return
    }
    const ptyId = session.transport.getPtyId()
    if (pushedImage.ptyId !== ptyId || pushedImage.endSeq !== endSeq) {
      pushedImage = { ptyId, endSeq, readThrough: 0, owesEscapeTail: false }
      pushedImageSignals = new CoveredOutputSignals()
    }
    const readFrom = Math.max(startSeq, pushedImage.readThrough)
    const readTo = Math.min(chunk.seq, endSeq)
    if (readTo <= readFrom) {
      return
    }
    pushedImage.readThrough = readTo
    const rawLength = chunk.seq - startSeq
    const text = chunk.unstrippedData?.slice(-rawLength) ?? chunk.data
    const mapsToSeq = rawLength === text.length
    const covered = mapsToSeq
      ? text.slice(readFrom - startSeq, readTo - startSeq)
      : readTo === chunk.seq
        ? text
        : ''
    // The byte observers saw the whole chunk; only the terminal's own handlers did not.
    let output = pushedImageSignals.read(covered).match(OSC_SEQUENCE)?.join('') ?? ''
    if (output) {
      const escapeTail = session.restoredSnapshot.pushedEscapeTailAt(endSeq)
      output = `${LEAVE_SEQUENCE}${output}${escapeTail}`
      pushedImage.owesEscapeTail = !escapeTail
    }
    if (readTo === endSeq && pushedImage.owesEscapeTail) {
      output += pushedImageSignals.resumeSequence
    }
    if (output) {
      session.writePtyOutputToXterm(output, true)
    }
  }
}
