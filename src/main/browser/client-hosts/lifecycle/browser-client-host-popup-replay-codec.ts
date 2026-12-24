import {
  BROWSER_CLIENT_POPUP_STATE_METHOD,
  type BrowserClientPopupStateParams,
  type BrowserClientPopupStateSnapshot
} from '../../../../shared/browser/client-hosting/browser-client-popup-protocol'
import type { BrowserClientHostLeaseAuthority } from '../../../../shared/browser/client-hosting/browser-client-host-protocol'

export type PopupStateCloseOutcome =
  | { kind: 'done' }
  | { kind: 'retry' }
  | { kind: 'stale'; storedRevision?: number }

export function popupStateParamsFromSnapshot(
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

export function popupKey(
  snapshot: Pick<BrowserClientPopupStateSnapshot, 'openerBrowserPageId' | 'browserPageId'>
): string {
  return `${snapshot.openerBrowserPageId}\0${snapshot.browserPageId}`
}

export function popupByKeyMap(
  popups: readonly BrowserClientPopupStateSnapshot[] | undefined
): Map<string, BrowserClientPopupStateSnapshot> {
  return new Map((popups ?? []).map((snapshot) => [popupKey(snapshot), snapshot]))
}

export function invokePopupStateSend(
  send: (method: string, params: BrowserClientPopupStateParams) => Promise<unknown>,
  params: BrowserClientPopupStateParams
): Promise<unknown> {
  try {
    return Promise.resolve(send(BROWSER_CLIENT_POPUP_STATE_METHOD, params))
  } catch (error) {
    return Promise.reject(error)
  }
}

export function isRuntimeBusyValue(value: unknown): boolean {
  if (!value || typeof value !== 'object') {
    return false
  }
  if (
    'ok' in value &&
    value.ok === false &&
    'error' in value &&
    value.error &&
    typeof value.error === 'object'
  ) {
    return 'code' in value.error && value.error.code === 'runtime_busy'
  }
  if ('code' in value && value.code === 'runtime_busy') {
    return true
  }
  return value instanceof Error && value.message === 'runtime_busy'
}

export function waitReplayDelay(ms: number): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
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
