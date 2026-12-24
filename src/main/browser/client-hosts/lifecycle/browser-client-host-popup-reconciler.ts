import {
  BROWSER_CLIENT_POPUP_STATE_METHOD,
  type BrowserClientPopupStateParams,
  type BrowserClientPopupStateSnapshot
} from '../../../../shared/browser/client-hosting/browser-client-popup-protocol'
import type { BrowserClientHostLeaseAuthority } from '../../../../shared/browser/client-hosting/browser-client-host-protocol'
import { prepareBrowserClientPopupInventoryForAttach } from '../../client-pages/lifecycle/browser-client-popup-inventory'

const MAX_STALE_CLOSE_RETRIES = 2

type PendingCloseEntry = {
  snapshot: BrowserClientPopupStateSnapshot
  nextRevision: number
}

type PopupStateCloseOutcome =
  | { kind: 'done' }
  | { kind: 'retry' }
  | { kind: 'stale'; storedRevision?: number }

function popupStateParamsFromSnapshot(
  authority: Pick<BrowserClientHostLeaseAuthority, 'browserHostClientId' | 'browserHostGeneration'>,
  snapshot: BrowserClientPopupStateSnapshot,
  state: 'open' | 'closed',
  options?: { openerPageHostGeneration?: number; revision?: number }
): BrowserClientPopupStateParams {
  return {
    browserHostClientId: authority.browserHostClientId,
    browserHostGeneration: authority.browserHostGeneration,
    browserPageId: snapshot.browserPageId,
    openerBrowserPageId: snapshot.openerBrowserPageId,
    openerPageHostGeneration:
      options?.openerPageHostGeneration ?? snapshot.openerPageHostGeneration,
    revision: options?.revision ?? snapshot.revision,
    state,
    url: snapshot.url,
    title: snapshot.title,
    loading: state === 'closed' ? false : snapshot.loading
  }
}

function popupKey(
  snapshot: Pick<BrowserClientPopupStateSnapshot, 'openerBrowserPageId' | 'browserPageId'>
): string {
  return `${snapshot.openerBrowserPageId}\0${snapshot.browserPageId}`
}

function popupByKeyMap(
  popups: readonly BrowserClientPopupStateSnapshot[] | undefined
): Map<string, BrowserClientPopupStateSnapshot> {
  return new Map((popups ?? []).map((snapshot) => [popupKey(snapshot), snapshot]))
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

function invokePopupStateSend(
  send: (method: string, params: BrowserClientPopupStateParams) => Promise<unknown>,
  params: BrowserClientPopupStateParams
): Promise<unknown> {
  try {
    return Promise.resolve(send(BROWSER_CLIENT_POPUP_STATE_METHOD, params))
  } catch (error) {
    return Promise.reject(error)
  }
}

function classifyAckPayload(payload: unknown): PopupStateCloseOutcome {
  if (!payload || typeof payload !== 'object' || !('accepted' in payload)) {
    return { kind: 'done' }
  }
  if (payload.accepted === true) {
    return { kind: 'done' }
  }
  if (payload.accepted === false) {
    const reason = 'reason' in payload ? payload.reason : undefined
    if (reason === 'absent') {
      return { kind: 'done' }
    }
    const storedRevision =
      'storedRevision' in payload &&
      typeof payload.storedRevision === 'number' &&
      Number.isSafeInteger(payload.storedRevision) &&
      payload.storedRevision >= 1
        ? payload.storedRevision
        : undefined
    return { kind: 'stale', storedRevision }
  }
  return { kind: 'retry' }
}

export function classifyPopupStateCloseResponse(response: unknown): PopupStateCloseOutcome {
  if (response && typeof response === 'object' && 'ok' in response) {
    if (response.ok !== true) {
      return { kind: 'retry' }
    }
    return classifyAckPayload('result' in response ? response.result : undefined)
  }
  return classifyAckPayload(response)
}

/** Reconciles popups opened, updated, or closed between attach snapshot capture and `ready`. */
export class PreReadyPopupCloseReplayer {
  private readonly pendingByOpener = new Map<string, Map<string, PendingCloseEntry>>()
  private readonly attachedLiveByOpener = new Map<
    string,
    Map<string, BrowserClientPopupStateSnapshot>
  >()

  constructor(
    private readonly send: (
      method: string,
      params: BrowserClientPopupStateParams
    ) => Promise<unknown>
  ) {}

  replayOnReady(
    authority: BrowserClientHostLeaseAuthority,
    attachedPopups: readonly BrowserClientPopupStateSnapshot[] | undefined,
    livePopups: readonly BrowserClientPopupStateSnapshot[] | undefined
  ): void {
    this.pendingByOpener.clear()
    this.attachedLiveByOpener.clear()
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
      for (const live of sanitized) {
        void invokePopupStateSend(
          this.send,
          popupStateParamsFromSnapshot(authority, live, 'open')
        ).catch(() => undefined)
      }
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
    this.pendingByOpener.clear()
    this.attachedLiveByOpener.clear()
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
