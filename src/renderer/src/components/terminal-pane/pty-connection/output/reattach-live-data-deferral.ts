import { deliverTerminalDataWithDeferredCredit } from '@/lib/pane-manager/terminal-output/terminal-delivery-credit'
import { waitForTerminalReplayWritesParsed } from '@/lib/pane-manager/terminal-replay/replay-guard'
import { flushTerminalOutput } from '@/lib/pane-manager/terminal-output/pane-terminal-output-scheduler'
import { enforceTerminalCurrentScrollIntent } from '@/lib/pane-manager/terminal-scroll/terminal-scroll-intent'
import {
  MAX_DEFERRED_REATTACH_LIVE_CHARS,
  DeferredReattachLiveDataQueue,
  type DeferredReattachLiveDataChunk
} from './deferred-reattach-live-data-queue'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneSessionBase } from '../pane-session-field-groups'

type ReattachLiveDataDeferralSession = PaneSessionBase &
  Pick<ConnectPanePtySession, 'transportStreamGeneration' | 'dataCallback' | 'answerDroppedQuery'>

/** Holds live output back while reattaches paint; the last one to finish delivers it after the replay. */
export class ReattachLiveDataDeferral {
  private queue: DeferredReattachLiveDataQueue | null = null
  private unfinished = 0
  private owners = new Map<number, { failed: boolean }>()

  constructor(private readonly session: ReattachLiveDataDeferralSession) {}

  get active(): boolean {
    return this.queue !== null
  }

  begin(ownerGeneration: number): void {
    this.unfinished += 1
    if (this.unfinished === 1) {
      this.queue = new DeferredReattachLiveDataQueue()
      this.owners = new Map()
    }
    if (!this.owners.has(ownerGeneration)) {
      this.owners.set(ownerGeneration, { failed: false })
    }
  }

  beginIfUnowned(ownerGeneration: number): void {
    if (!this.owners.has(ownerGeneration)) {
      this.begin(ownerGeneration)
    }
  }

  defer(chunk: DeferredReattachLiveDataChunk): void {
    this.queue?.enqueue(chunk)
  }

  setCovered(seq: number | undefined, image: number): void {
    this.queue?.setCovered(seq, image)
  }

  finish(accepted: boolean, ownerGeneration: number): void {
    if (this.unfinished <= 0) {
      return
    }
    const owner = this.owners.get(ownerGeneration)
    if (!accepted && owner) {
      owner.failed = true
    }
    this.unfinished -= 1
    if (this.unfinished > 0) {
      return
    }
    const { queue, owners } = this
    this.queue = null
    this.owners = new Map()
    if (this.session.disposed) {
      queue?.discard()
      return
    }
    const currentFailed = owners.get(this.session.transportStreamGeneration)?.failed === true
    if (!currentFailed) {
      for (const query of queue?.takeEvictedQueries() ?? []) {
        this.session.answerDroppedQuery(query)
      }
    }
    this.deliver(queue?.takeAll() ?? [], currentFailed)
  }

  dispose(): void {
    const { queue } = this
    this.queue = null
    queue?.discard()
    this.unfinished = 0
    this.owners = new Map()
  }

  // Why: paint the authoritative replay first, then admit deferred live chunks so the replay clear can't erase newer output.
  private deliver(chunks: DeferredReattachLiveDataChunk[], currentFailed: boolean): void {
    const { session } = this
    const ptyId = session.transport.getPtyId()
    const streamGeneration = session.transportStreamGeneration
    let delivered = false
    for (const chunk of chunks) {
      if (currentFailed || chunk.ptyId !== ptyId || chunk.streamGeneration !== streamGeneration) {
        chunk.ackCredit?.()
        continue
      }
      const write = (): void => session.dataCallback(chunk.data, chunk.meta, chunk.streamGeneration)
      if (chunk.ackCredit) {
        deliverTerminalDataWithDeferredCredit(chunk.ackCredit, write)
      } else {
        write()
      }
      delivered = true
    }
    if (delivered) {
      this.followScrollIntentOnceParsed(ptyId, streamGeneration)
    }
  }

  // Why: replay restores the viewport before these newer bytes parse; settle the deferred slice, then apply the latest user intent.
  private followScrollIntentOnceParsed(ptyId: string | null, streamGeneration: number): void {
    const { session } = this
    const { terminal } = session.pane
    flushTerminalOutput(terminal, { maxChars: MAX_DEFERRED_REATTACH_LIVE_CHARS })
    void waitForTerminalReplayWritesParsed(terminal).then(() => {
      if (
        session.disposed ||
        !session.deps.isVisibleRef.current ||
        session.transport.getPtyId() !== ptyId ||
        session.transportStreamGeneration !== streamGeneration
      ) {
        return
      }
      enforceTerminalCurrentScrollIntent(terminal)
    })
  }
}
