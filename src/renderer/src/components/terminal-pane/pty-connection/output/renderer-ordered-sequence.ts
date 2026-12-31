import type { PtyDataMeta } from '../../pty-transport/delivery/pty-dispatcher'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

type RendererOrderedSequenceSession = Pick<
  ConnectPanePtySession,
  'transport' | 'restoredSnapshot' | 'streamPosition' | 'getChunkAfterSnapshot'
>

type PtySeqMark = { ptyId: string; seq: number }

/** How far the pane has got in its PTY's output seq domain, and when that domain restarts. */
export class RendererOrderedSequence {
  // Highest seq already painted, covered by a snapshot, or consumed.
  private ordered: PtySeqMark | null = null
  // Seq of the last delivery, painted or not.
  private channel: PtySeqMark | null = null

  constructor(private readonly session: RendererOrderedSequenceSession) {}

  seqFor(ptyId: string): number | null {
    return this.ordered?.ptyId === ptyId ? this.ordered.seq : null
  }

  record(meta?: Pick<PtyDataMeta, 'seq'>): void {
    if (typeof meta?.seq !== 'number') {
      return
    }
    const ptyId = this.session.transport.getPtyId()
    if (!ptyId) {
      return
    }
    this.ordered = { ptyId, seq: Math.max(this.seqFor(ptyId) ?? meta.seq, meta.seq) }
  }

  resetForPtyExit(exitedPtyId: string): void {
    const { restoredSnapshot } = this.session
    // Why: an exit ends this ptyId's seq domain; a revived id restarts main's counter, so both seq high-water marks (ordered + restored baseline) must reset here or they drop revived bytes as duplicates.
    if (restoredSnapshot.belongsTo(exitedPtyId)) {
      restoredSnapshot.clear()
    }
    if (this.channel?.ptyId === exitedPtyId) {
      this.channel = null
    }
    this.forgetPosition(exitedPtyId)
  }

  /** Output is missing between the last delivery and this one. */
  hasGapBefore(data: string, meta: PtyDataMeta | undefined): boolean {
    return (
      typeof meta?.seq === 'number' &&
      this.channel?.ptyId === this.session.transport.getPtyId() &&
      this.channel?.seq !== meta.seq - (meta.rawLength ?? data.length)
    )
  }

  observeRegression(meta: PtyDataMeta | undefined): void {
    if (typeof meta?.seq !== 'number') {
      return
    }
    const ptyId = this.session.transport.getPtyId()
    if (!ptyId) {
      return
    }
    if (this.channel?.ptyId === ptyId && meta.seq < this.channel.seq) {
      // Why: pty:data is FIFO, so seq regresses only when a session revived without an observed exit and restarted its counter; drop the stale baseline.
      this.forgetPosition(ptyId)
    }
    this.channel = { ptyId, seq: meta.seq }
  }

  /** The part of a hidden delivery past the ordered seq; null when it cannot be cut out. */
  dataAfterOrdered(data: string, meta: PtyDataMeta | undefined): string | null {
    const { ordered, session } = this
    if (ordered === null || session.transport.getPtyId() !== ordered.ptyId) {
      return data
    }
    const chunk = { data, seq: meta?.seq, rawLength: meta?.rawLength }
    return session.getChunkAfterSnapshot(chunk, ordered.seq)?.data ?? null
  }

  private forgetPosition(ptyId: string): void {
    if (this.ordered?.ptyId === ptyId) {
      this.ordered = null
    }
    this.session.streamPosition.reset(ptyId)
  }
}
