import { useCallback, useSyncExternalStore } from 'react'
import { createListenerSet } from '#shared/collections/listener-set'
import { errorMessage } from '#shared/errors/error-message'
import { hasRuntimeRpcErrorCode } from '#shared/remote-runtime/rpc/runtime-rpc-error-code'
import { redactKagiSessionToken } from '#shared/browser/navigation/browser-url'
import type { BrowserLoadError } from '#shared/browser/workspaces/browser-workspace-types'
import type { RemoteBrowserPageHandle } from '@/store/slices/browser/browser-slice-contract'
import { useAppStoreEntry } from '@/store/use-app-store-keys'

type RemotePage = Pick<RemoteBrowserPageHandle, 'environmentId' | 'remotePageId'>

// By the host's page id: the local row can be replaced while the tab opens.
const failures = new Map<string, BrowserLoadError>()
const listeners = createListenerSet()
const keyOf = (page: RemotePage): string => `${page.environmentId}\n${page.remotePageId}`

const TIMED_OUT = { code: -7, description: '' }

/** Never the message itself: it can name the full address, with its password or token. */
function safeFailure(error: unknown): Pick<BrowserLoadError, 'code' | 'description'> {
  const netError = /\b(ERR_[A-Z0-9_]+) \((-\d+)\)/.exec(errorMessage(error))
  if (netError) {
    return { code: Number(netError[2]), description: netError[1] }
  }
  // The host may still be loading a slow page.
  const timedOut = ['runtime_timeout', 'browser_timeout'].some((code) =>
    hasRuntimeRpcErrorCode(error, code)
  )
  return timedOut ? TIMED_OUT : { code: 0, description: '' }
}

/** The tab was created blank, then its address failed to reach the host: the tab has to say so. */
export function noteRemoteBrowserFirstAddressFailed(
  page: RemotePage,
  url: string,
  error: unknown
): void {
  failures.set(keyOf(page), {
    ...safeFailure(error),
    validatedUrl: redactKagiSessionToken(url)
  })
  listeners.notify()
}

export function clearRemoteBrowserFirstAddressFailure(page: RemotePage | undefined): void {
  if (page && failures.delete(keyOf(page))) {
    listeners.notify()
  }
}

export function useRemoteBrowserFirstAddressFailure(pageId: string): BrowserLoadError | null {
  const key = useAppStoreEntry('remoteBrowserPageHandlesByPageId', pageId, (handle) =>
    handle ? keyOf(handle) : null
  )
  const read = useCallback(() => (key ? (failures.get(key) ?? null) : null), [key])
  return useSyncExternalStore(listeners.subscribe, read, read)
}
