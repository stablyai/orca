import {
  BROWSER_CLIENT_POPUP_PAGES_HOST_CAPABILITY,
  BROWSER_CLIENT_POPUP_STATE_METHOD,
  type BrowserClientPopupStateParams,
  type BrowserClientPopupStateSnapshot
} from '../../../../shared/browser/client-hosting/browser-client-popup-protocol'
import {
  BrowserClientHostAttachParams,
  type BrowserClientHostEvent,
  type BrowserClientHostLeaseAuthority
} from '../../../../shared/browser/client-hosting/browser-client-host-protocol'
import { prepareBrowserClientPageInventoryForAttach } from '../../client-pages/lifecycle/browser-client-page-inventory'
import { prepareBrowserClientPopupInventoryForAttach } from '../../client-pages/lifecycle/browser-client-popup-inventory'
import type { PairedRuntimeBrowserHostLeaseOptions } from '../leases/paired-runtime-browser-host-lease-options'

export function browserHostLeaseAuthorityFromReady(
  options: PairedRuntimeBrowserHostLeaseOptions,
  ready: Extract<ReturnType<typeof BrowserClientHostEvent.parse>, { type: 'ready' }>
): BrowserClientHostLeaseAuthority {
  return Object.freeze({
    authorityRuntimeId: options.authorityRuntimeId,
    authorityEpoch: ready.authorityEpoch,
    browserHostClientId: options.browserHostClientId,
    browserHostGeneration: ready.browserHostGeneration,
    ...(ready.pageCommandProtocolVersion
      ? { pageCommandProtocolVersion: ready.pageCommandProtocolVersion }
      : {}),
    ...(ready.pageInventoryProtocolVersion
      ? { pageInventoryProtocolVersion: ready.pageInventoryProtocolVersion }
      : {}),
    ...(ready.leaseReconnectProtocolVersion
      ? { leaseReconnectProtocolVersion: ready.leaseReconnectProtocolVersion }
      : {}),
    ...(ready.pageReconciliationProtocolVersion
      ? { pageReconciliationProtocolVersion: ready.pageReconciliationProtocolVersion }
      : {}),
    ...(ready.fileChannelProtocolVersion
      ? { fileChannelProtocolVersion: ready.fileChannelProtocolVersion }
      : {}),
    ...(ready.popupStateProtocolVersion
      ? { popupStateProtocolVersion: ready.popupStateProtocolVersion }
      : {})
  })
}

export function matchesOptionalLeaseProtocol(
  actual: 1 | undefined,
  requested: 1 | undefined
): boolean {
  return actual === undefined || actual === requested
}

function closedPopupStateParams(
  authority: Pick<BrowserClientHostLeaseAuthority, 'browserHostClientId' | 'browserHostGeneration'>,
  snapshot: BrowserClientPopupStateSnapshot,
  openerPageHostGeneration = snapshot.openerPageHostGeneration
): BrowserClientPopupStateParams {
  return {
    browserHostClientId: authority.browserHostClientId,
    browserHostGeneration: authority.browserHostGeneration,
    browserPageId: snapshot.browserPageId,
    openerBrowserPageId: snapshot.openerBrowserPageId,
    openerPageHostGeneration,
    revision: snapshot.revision + 1,
    state: 'closed',
    url: snapshot.url,
    title: snapshot.title,
    loading: false
  }
}

function popupKey(
  snapshot: Pick<BrowserClientPopupStateSnapshot, 'openerBrowserPageId' | 'browserPageId'>
): string {
  return `${snapshot.openerBrowserPageId}\0${snapshot.browserPageId}`
}

function popupKeySet(popups: readonly BrowserClientPopupStateSnapshot[] | undefined): Set<string> {
  return new Set((popups ?? []).map(popupKey))
}

function addPendingPopupSnapshot(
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

function isPopupStateSendAccepted(response: unknown): boolean {
  if (response && typeof response === 'object' && 'ok' in response) {
    return response.ok === true
  }
  return true
}

/** Tracks popups snapshotted on attach that closed before `ready` enabled popupState RPCs. */
export class PreReadyPopupCloseReplayer {
  private readonly pendingByOpener = new Map<string, Map<string, BrowserClientPopupStateSnapshot>>()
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
    if (authority.popupStateProtocolVersion !== 1 || !attachedPopups?.length) {
      return
    }
    const liveKeys = popupKeySet(livePopups)
    for (const snapshot of attachedPopups) {
      if (liveKeys.has(popupKey(snapshot))) {
        addPendingPopupSnapshot(this.attachedLiveByOpener, snapshot)
        continue
      }
      addPendingPopupSnapshot(this.pendingByOpener, snapshot)
      void invokePopupStateSend(this.send, closedPopupStateParams(authority, snapshot)).catch(
        () => undefined
      )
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
        const liveKeys = popupKeySet(livePopups)
        for (const snapshot of attachedLive.values()) {
          if (!liveKeys.has(popupKey(snapshot))) {
            addPendingPopupSnapshot(this.pendingByOpener, snapshot)
          }
        }
      }
    }
    const pending = this.pendingByOpener.get(command.browserPageId)
    if (!pending || pending.size === 0) {
      return
    }
    for (const snapshot of pending.values()) {
      void invokePopupStateSend(
        this.send,
        closedPopupStateParams(authority, snapshot, command.pageHostGeneration)
      )
        .then((response) => {
          if (!isPopupStateSendAccepted(response)) {
            return
          }
          const current = this.pendingByOpener.get(command.browserPageId)
          if (current === pending && current.get(snapshot.browserPageId) === snapshot) {
            current.delete(snapshot.browserPageId)
            if (current.size === 0) {
              this.pendingByOpener.delete(command.browserPageId)
            }
          }
        })
        .catch(() => undefined)
    }
  }

  clear(): void {
    this.pendingByOpener.clear()
    this.attachedLiveByOpener.clear()
  }
}

export function assertBrowserClientHostAttachOptions(
  options: PairedRuntimeBrowserHostLeaseOptions
): void {
  if (
    (options.pageInventoryProtocolVersion === undefined) !==
    (options.getPageInventory === undefined)
  ) {
    throw new Error('Browser host page inventory negotiation is incomplete')
  }
  if (
    options.leaseReconnectProtocolVersion !== undefined &&
    options.pageInventoryProtocolVersion === undefined
  ) {
    throw new Error('Browser host reconnect requires page inventory negotiation')
  }
  if (
    options.pageReconciliationProtocolVersion !== undefined &&
    (options.pageCommandProtocolVersion !== 1 ||
      options.onPageCommand === undefined ||
      options.pageInventoryProtocolVersion !== 1 ||
      options.getPageInventory === undefined)
  ) {
    throw new Error('Browser page reconciliation requires command and inventory negotiation')
  }
}

export function createBrowserClientHostAttachRequest(
  options: PairedRuntimeBrowserHostLeaseOptions
) {
  const pageCommandProtocolVersion = options.onPageCommand
    ? options.pageCommandProtocolVersion
    : undefined
  const pageInventory = options.getPageInventory
    ? prepareBrowserClientPageInventoryForAttach(options.getPageInventory())
    : undefined
  const pageInventoryProtocolVersion = pageInventory
    ? options.pageInventoryProtocolVersion
    : undefined
  const leaseReconnectProtocolVersion = pageInventoryProtocolVersion
    ? options.leaseReconnectProtocolVersion
    : undefined
  const pageReconciliationProtocolVersion =
    pageCommandProtocolVersion && pageInventoryProtocolVersion
      ? options.pageReconciliationProtocolVersion
      : undefined
  const fileChannelProtocolVersion = pageCommandProtocolVersion
    ? options.fileChannelProtocolVersion
    : undefined
  const popupStateProtocolVersion = options.hostCapabilities.includes(
    BROWSER_CLIENT_POPUP_PAGES_HOST_CAPABILITY
  )
    ? (1 as const)
    : undefined
  const rawPopups = options.getPopupInventory?.()
  const popupInventory = rawPopups
    ? prepareBrowserClientPopupInventoryForAttach(rawPopups)
    : undefined
  const params = BrowserClientHostAttachParams.parse({
    authorityRuntimeId: options.authorityRuntimeId,
    browserHostClientId: options.browserHostClientId,
    hostCapabilities: [...options.hostCapabilities],
    ...(pageCommandProtocolVersion ? { pageCommandProtocolVersion } : {}),
    ...(pageInventoryProtocolVersion
      ? {
          pageInventoryProtocolVersion,
          pageInventory
        }
      : {}),
    ...(popupInventory ? { popupInventory } : {}),
    ...(leaseReconnectProtocolVersion ? { leaseReconnectProtocolVersion } : {}),
    ...(pageReconciliationProtocolVersion ? { pageReconciliationProtocolVersion } : {}),
    ...(fileChannelProtocolVersion ? { fileChannelProtocolVersion } : {})
  })
  return {
    pageCommandProtocolVersion,
    pageInventoryProtocolVersion,
    leaseReconnectProtocolVersion,
    pageReconciliationProtocolVersion,
    fileChannelProtocolVersion,
    popupStateProtocolVersion,
    params
  }
}
