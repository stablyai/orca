import { randomUUID } from 'node:crypto'
import type { ProviderRelayAttachResult } from '../daemon/protocol/daemon-provider-relay-protocol'

type CurrentAttach = {
  id: string
  /** This attach's pieces are known to carry its ID: its reply echoed it, or a piece arrived tagged. */
  tagged: boolean
  /** Untagged pieces routed while `tagged`: a daemon that should stamp them did not. */
  untagged: number
}

type LinePiece = { seq: number; line: string; more?: true; attachmentId?: string }

/**
 * Each relay's long lines, joined from their pieces (`more: true`) until the piece without it, and
 * the attach those pieces belong to (STA-19116). A daemon that echoes `attachmentId` stamps it on
 * every piece, so a superseded attach's stray remainder is dropped instead of joining (or being read
 * as) the current attach's record; that attach replays the record whole. Pieces without an ID (an
 * older daemon) join exactly as before and are never dropped.
 */
export class ProviderRelayLinePieces {
  private readonly partial = new Map<string, { seq: number; pieces: string[] }>()
  private readonly current = new Map<string, CurrentAttach>()

  /** Sends a new attach with a fresh ID; its half-joined line, if any, is gone. */
  async attach(
    relayId: string,
    send: (attachmentId: string) => Promise<ProviderRelayAttachResult>
  ): Promise<ProviderRelayAttachResult> {
    this.partial.delete(relayId)
    const id = randomUUID()
    const current: CurrentAttach = { id, tagged: false, untagged: 0 }
    this.current.set(relayId, current)
    const result = await send(id)
    current.tagged ||= result.attachmentId === id
    return result
  }

  forget(relayId: string): void {
    this.partial.delete(relayId)
    this.current.delete(relayId)
  }

  /** The stream dropped: no half-joined line can be completed. */
  clear(): void {
    this.partial.clear()
  }

  /** How many untagged pieces arrived for this relay's tagged attach; they were joined anyway. */
  untaggedOnTaggedAttach(relayId: string): number {
    return this.current.get(relayId)?.untagged ?? 0
  }

  /** The whole line this piece completes, or null while it is still joining or was dropped. */
  take(relayId: string, { seq, line, more, attachmentId }: LinePiece): string | null {
    if (!this.admit(relayId, attachmentId)) {
      return null
    }
    const held = this.partial.get(relayId)
    if (more) {
      if (held && held.seq === seq) {
        held.pieces.push(line)
      } else {
        this.partial.set(relayId, { seq, pieces: [line] })
      }
      return null
    }
    this.partial.delete(relayId)
    return held && held.seq === seq ? held.pieces.join('') + line : line
  }

  /**
   * False only for a piece tagged with another attach's ID. An untagged piece is never dropped: once
   * the current attach is known tagged it is counted and logged, so a missing tag cannot lose data.
   */
  private admit(relayId: string, attachmentId: unknown): boolean {
    const current = this.current.get(relayId)
    if (typeof attachmentId === 'string') {
      if (current && attachmentId !== current.id) {
        return false
      }
      if (current) {
        current.tagged = true
      }
      return true
    }
    if (current?.tagged) {
      current.untagged += 1
      if (current.untagged === 1) {
        console.warn('[provider-relay] untagged line piece on a tagged attach; joined as before')
      }
    }
    return true
  }
}
