import { type WebContents, type WebFrameMain, webFrameMain } from 'electron'

/** Tracks only guests with active pending passkey frames, indexed by page id to avoid O(H) scans. */
export class BrowserPasskeyPendingGuestIndex {
  private readonly framesByGuest = new Map<number, Map<number, WebFrameMain>>()
  // Guests that already have navigation/crash/destroy listeners attached.
  private readonly watchedGuestIds = new Set<number>()
  private readonly pageIdByGuest = new Map<number, string>()
  private readonly guestIdsByPage = new Map<string, Set<number>>()
  private readonly unmappedGuestIds = new Set<number>()

  getLiveFramesMap(guestId: number): Map<number, WebFrameMain> | undefined {
    const frames = this.framesByGuest.get(guestId)
    if (!frames) {
      return undefined
    }
    this.pruneRemovedFrames(frames)
    if (frames.size === 0) {
      this.framesByGuest.delete(guestId)
      return undefined
    }
    return frames
  }

  getOrCreateFramesMap(
    guest: WebContents,
    onGuestChanged: (guestId: number, destroyed?: boolean) => void
  ): Map<number, WebFrameMain> {
    this.ensureGuestWatched(guest, onGuestChanged)
    const existing = this.framesByGuest.get(guest.id)
    if (existing) {
      return existing
    }
    const frames = new Map<number, WebFrameMain>()
    this.framesByGuest.set(guest.id, frames)
    return frames
  }

  private ensureGuestWatched(
    guest: WebContents,
    onGuestChanged: (guestId: number, destroyed?: boolean) => void
  ): void {
    const guestId = guest.id
    if (this.watchedGuestIds.has(guestId)) {
      return
    }
    this.watchedGuestIds.add(guestId)
    // A new document can't inherit the old one's request; a new top document replaces every frame.
    guest.on(
      'did-frame-navigate',
      (_event, _url, _code, _status, isMainFrame, processId, routingId) => {
        const frames = this.framesByGuest.get(guestId)
        if (!frames) {
          return
        }
        if (isMainFrame) {
          this.framesByGuest.delete(guestId)
          onGuestChanged(guestId)
          return
        }
        const navigated = webFrameMain.fromId(processId, routingId)
        if (navigated && frames.delete(navigated.frameTreeNodeId)) {
          this.dropIfEmpty(guestId, frames)
          onGuestChanged(guestId)
        }
      }
    )
    guest.on('render-process-gone', () => {
      if (!this.framesByGuest.delete(guestId)) {
        return
      }
      onGuestChanged(guestId)
    })
    guest.once('destroyed', () => {
      this.watchedGuestIds.delete(guestId)
      this.framesByGuest.delete(guestId)
      onGuestChanged(guestId, true)
    })
  }

  getRawFramesMap(guestId: number): Map<number, WebFrameMain> | undefined {
    return this.framesByGuest.get(guestId)
  }

  deleteGuestFrames(guestId: number): boolean {
    return this.framesByGuest.delete(guestId)
  }

  dropIfEmpty(guestId: number, frames: Map<number, WebFrameMain>): void {
    if (frames.size === 0) {
      this.framesByGuest.delete(guestId)
    }
  }

  // A removed iframe never reports that its request settled.
  pruneRemovedFrames(frames: Map<number, WebFrameMain>): void {
    for (const [node, frame] of frames) {
      if (frame.isDestroyed() || frame.detached) {
        frames.delete(node)
      }
    }
  }

  liveFrames(guestId: number): WebFrameMain[] {
    const frames = this.getLiveFramesMap(guestId)
    return frames ? [...frames.values()] : []
  }

  getMappedPageId(guestId: number): string | undefined {
    return this.pageIdByGuest.get(guestId)
  }

  dropUnmapped(guestId: number): void {
    this.unmappedGuestIds.delete(guestId)
  }

  setGuestPage(guestId: number, browserPageId: string | null): void {
    const previousPageId = this.pageIdByGuest.get(guestId)
    if (previousPageId && previousPageId !== browserPageId) {
      this.removeFromPageBucket(previousPageId, guestId)
    }
    this.unmappedGuestIds.delete(guestId)

    if (!this.framesByGuest.has(guestId)) {
      if (previousPageId) {
        this.removeFromPageBucket(previousPageId, guestId)
        this.pageIdByGuest.delete(guestId)
      }
      return
    }

    if (browserPageId) {
      this.pageIdByGuest.set(guestId, browserPageId)
      let bucket = this.guestIdsByPage.get(browserPageId)
      if (!bucket) {
        bucket = new Set()
        this.guestIdsByPage.set(browserPageId, bucket)
      }
      bucket.add(guestId)
      return
    }

    this.pageIdByGuest.delete(guestId)
    this.unmappedGuestIds.add(guestId)
  }

  candidateGuestIdsForPage(browserPageId: string): number[] {
    const pageGuests = this.guestIdsByPage.get(browserPageId)
    if (!pageGuests && this.unmappedGuestIds.size === 0) {
      return []
    }
    const candidates: number[] = []
    if (pageGuests) {
      for (const guestId of pageGuests) {
        candidates.push(guestId)
      }
    }
    for (const guestId of this.unmappedGuestIds) {
      candidates.push(guestId)
    }
    return candidates
  }

  private removeFromPageBucket(browserPageId: string, guestId: number): void {
    const bucket = this.guestIdsByPage.get(browserPageId)
    if (!bucket) {
      return
    }
    bucket.delete(guestId)
    if (bucket.size === 0) {
      this.guestIdsByPage.delete(browserPageId)
    }
  }
}
