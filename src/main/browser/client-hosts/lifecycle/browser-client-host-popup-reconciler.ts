import type {
  BrowserClientPopupStateParams,
  BrowserClientPopupStateSnapshot
} from '../../../../shared/browser/client-hosting/browser-client-popup-protocol'
import type { BrowserClientHostLeaseAuthority } from '../../../../shared/browser/client-hosting/browser-client-host-protocol'
import { prepareBrowserClientPopupInventoryForAttach } from '../../client-pages/lifecycle/browser-client-popup-inventory'
import {
  classifyPopupStateCloseResponse,
  invokePopupStateSend,
  isRuntimeBusyValue,
  popupByKeyMap,
  popupKey,
  popupStateParamsFromSnapshot,
  waitReplayDelay
} from './browser-client-host-popup-replay-codec'

export { classifyPopupStateCloseResponse } from './browser-client-host-popup-replay-codec'

const MAX_STALE_CLOSE_RETRIES = 2
const MAX_OPEN_REPLAY_BUSY_RETRIES = 4
const DEFAULT_OPEN_REPLAY_RETRY_DELAY_MS = 25

type PendingCloseEntry = {
  snapshot: BrowserClientPopupStateSnapshot
  nextRevision: number
}

export type PreReadyPopupReplayerOptions = {
  openReplayRetryDelayMs?: number
  getLivePopups?: () => readonly BrowserClientPopupStateSnapshot[] | undefined
}

function addPendingClose(
  byOpener: Map<string, Map<string, PendingCloseEntry>>,
  snapshot: BrowserClientPopupStateSnapshot
): PendingCloseEntry {
  let byPopup = byOpener.get(snapshot.openerBrowserPageId)
  if (!byPopup) {
    byPopup = new Map()
    byOpener.set(snapshot.openerBrowserPageId, byPopup)
  }
  const existing = byPopup.get(snapshot.browserPageId)
  const entry: PendingCloseEntry = existing
    ? {
        snapshot,
        nextRevision: Math.max(existing.nextRevision, snapshot.revision + 1)
      }
    : { snapshot, nextRevision: snapshot.revision + 1 }
  byPopup.set(snapshot.browserPageId, entry)
  return entry
}

function addAttachedLiveSnapshot(
  byOpener: Map<string, Map<string, BrowserClientPopupStateSnapshot>>,
  snapshot: BrowserClientPopupStateSnapshot
): void {
  let byPopup = byOpener.get(snapshot.openerBrowserPageId)
  if (!byPopup) {
    byPopup = new Map()
    byOpener.set(snapshot.openerBrowserPageId, byPopup)
  }
  byPopup.set(snapshot.browserPageId, snapshot)
}

/** Reconciles popups opened, updated, or closed between attach snapshot capture and `ready`. */
export class PreReadyPopupCloseReplayer {
  private readonly pendingByOpener = new Map<string, Map<string, PendingCloseEntry>>()
  private readonly attachedLiveByOpener = new Map<
    string,
    Map<string, BrowserClientPopupStateSnapshot>
  >()
  private readonly openReplayRetryDelayMs: number
  private readonly getLivePopups?: () => readonly BrowserClientPopupStateSnapshot[] | undefined
  private readonly supersededOpenRevisions = new Map<string, number>()
  private replayEpoch = 0

  constructor(
    private readonly send: (
      method: string,
      params: BrowserClientPopupStateParams
    ) => Promise<unknown>,
    options: PreReadyPopupReplayerOptions = {}
  ) {
    this.openReplayRetryDelayMs =
      options.openReplayRetryDelayMs ?? DEFAULT_OPEN_REPLAY_RETRY_DELAY_MS
    this.getLivePopups = options.getLivePopups
  }

  noteLivePopupState(update: {
    openerBrowserPageId: string
    browserPageId: string
    state: 'open' | 'closed'
    revision?: number
  }): void {
    const key = popupKey(update)
    if (update.state === 'closed') {
      this.supersededOpenRevisions.set(key, Number.MAX_SAFE_INTEGER)
      return
    }
    if (typeof update.revision === 'number') {
      const previous = this.supersededOpenRevisions.get(key) ?? 0
      if (update.revision > previous) {
        this.supersededOpenRevisions.set(key, update.revision)
      }
    }
  }

  replayOnReady(
    authority: BrowserClientHostLeaseAuthority,
    attachedPopups: readonly BrowserClientPopupStateSnapshot[] | undefined,
    livePopups: readonly BrowserClientPopupStateSnapshot[] | undefined
  ): void {
    const epoch = ++this.replayEpoch
    this.pendingByOpener.clear()
    this.attachedLiveByOpener.clear()
    this.supersededOpenRevisions.clear()
    if (authority.popupStateProtocolVersion !== 1) {
      return
    }
    const attachedByKey = popupByKeyMap(attachedPopups)
    const liveByKey = popupByKeyMap(livePopups)
    for (const snapshot of attachedPopups ?? []) {
      if (liveByKey.has(popupKey(snapshot))) {
        addAttachedLiveSnapshot(this.attachedLiveByOpener, snapshot)
        continue
      }
      const entry = addPendingClose(this.pendingByOpener, snapshot)
      const openerMap = this.pendingByOpener.get(snapshot.openerBrowserPageId)
      if (openerMap) {
        void this.sendCloseWithStaleRetry(
          authority,
          openerMap,
          entry,
          snapshot.openerPageHostGeneration,
          false
        )
      }
    }
    const newlyOpenedOrUpdated: BrowserClientPopupStateSnapshot[] = []
    for (const live of livePopups ?? []) {
      const attached = attachedByKey.get(popupKey(live))
      if (!attached || live.revision > attached.revision) {
        newlyOpenedOrUpdated.push(live)
      }
    }
    if (newlyOpenedOrUpdated.length > 0) {
      const sanitized = prepareBrowserClientPopupInventoryForAttach(newlyOpenedOrUpdated) ?? []
      void this.replayOpenSnapshotsPaced(authority, sanitized, epoch)
    }
  }

  handleCommandSettled(
    authority: BrowserClientHostLeaseAuthority | null,
    command: { command: { type: string }; browserPageId: string; pageHostGeneration: number },
    result: { status: string },
    livePopups?: readonly BrowserClientPopupStateSnapshot[]
  ): void {
    if (
      command.command.type !== 'reclaimPage' ||
      result.status !== 'completed' ||
      !authority ||
      authority.popupStateProtocolVersion !== 1
    ) {
      return
    }
    if (livePopups !== undefined) {
      const attachedLive = this.attachedLiveByOpener.get(command.browserPageId)
      if (attachedLive) {
        this.attachedLiveByOpener.delete(command.browserPageId)
        const liveByKey = popupByKeyMap(livePopups)
        for (const snapshot of attachedLive.values()) {
          if (!liveByKey.has(popupKey(snapshot))) {
            addPendingClose(this.pendingByOpener, snapshot)
          }
        }
      }
    }
    const pending = this.pendingByOpener.get(command.browserPageId)
    if (!pending || pending.size === 0) {
      return
    }
    for (const entry of pending.values()) {
      void this.sendCloseWithStaleRetry(authority, pending, entry, command.pageHostGeneration, true)
    }
  }

  clear(): void {
    this.replayEpoch += 1
    this.pendingByOpener.clear()
    this.attachedLiveByOpener.clear()
    this.supersededOpenRevisions.clear()
  }

  private isOpenSnapshotStillCurrent(live: BrowserClientPopupStateSnapshot): boolean {
    const key = popupKey(live)
    const superseded = this.supersededOpenRevisions.get(key)
    if (superseded !== undefined && superseded >= live.revision) {
      return false
    }
    const currentLive = this.getLivePopups?.()
    if (currentLive === undefined) {
      return true
    }
    const match = currentLive.find(
      (candidate) =>
        candidate.openerBrowserPageId === live.openerBrowserPageId &&
        candidate.browserPageId === live.browserPageId &&
        candidate.openerPageHostGeneration === live.openerPageHostGeneration
    )
    return Boolean(match && match.revision === live.revision)
  }

  private async replayOpenSnapshotsPaced(
    authority: BrowserClientHostLeaseAuthority,
    snapshots: readonly BrowserClientPopupStateSnapshot[],
    epoch: number
  ): Promise<void> {
    for (const live of snapshots) {
      if (this.replayEpoch !== epoch) {
        return
      }
      const params = popupStateParamsFromSnapshot(authority, live, 'open')
      for (let attempt = 0; attempt <= MAX_OPEN_REPLAY_BUSY_RETRIES; attempt += 1) {
        if (this.replayEpoch !== epoch) {
          return
        }
        if (!this.isOpenSnapshotStillCurrent(live)) {
          break
        }
        let busy = false
        try {
          const response = await invokePopupStateSend(this.send, params)
          busy = isRuntimeBusyValue(response)
        } catch (error) {
          busy = isRuntimeBusyValue(error)
        }
        if (!busy || attempt === MAX_OPEN_REPLAY_BUSY_RETRIES) {
          break
        }
        await waitReplayDelay(this.openReplayRetryDelayMs * (attempt + 1))
      }
    }
  }

  private async sendCloseWithStaleRetry(
    authority: BrowserClientHostLeaseAuthority,
    ownerMap: Map<string, PendingCloseEntry>,
    entry: PendingCloseEntry,
    openerPageHostGeneration: number,
    deleteWhenDone: boolean
  ): Promise<void> {
    for (let attempt = 0; attempt <= MAX_STALE_CLOSE_RETRIES; attempt += 1) {
      if (
        this.pendingByOpener.get(entry.snapshot.openerBrowserPageId) !== ownerMap ||
        ownerMap.get(entry.snapshot.browserPageId) !== entry
      ) {
        return
      }
      const revision = entry.nextRevision
      let response: unknown
      try {
        response = await invokePopupStateSend(
          this.send,
          popupStateParamsFromSnapshot(authority, entry.snapshot, 'closed', {
            openerPageHostGeneration,
            revision
          })
        )
      } catch {
        return
      }
      const outcome = classifyPopupStateCloseResponse(response)
      if (outcome.kind === 'done') {
        if (
          deleteWhenDone &&
          this.pendingByOpener.get(entry.snapshot.openerBrowserPageId) === ownerMap &&
          ownerMap.get(entry.snapshot.browserPageId) === entry
        ) {
          ownerMap.delete(entry.snapshot.browserPageId)
          if (ownerMap.size === 0) {
            this.pendingByOpener.delete(entry.snapshot.openerBrowserPageId)
          }
        }
        return
      }
      if (outcome.kind === 'retry') {
        return
      }
      const bumped = Math.max(revision, outcome.storedRevision ?? revision) + 1
      if (!Number.isSafeInteger(bumped)) {
        return
      }
      entry.nextRevision = bumped
    }
  }
}
