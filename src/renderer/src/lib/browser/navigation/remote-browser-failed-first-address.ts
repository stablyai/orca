import { useCallback, useSyncExternalStore } from 'react'
import { createListenerSet } from '#shared/collections/listener-set'
import { errorMessage } from '#shared/errors/error-message'
import { redactKagiSessionToken } from '#shared/browser/navigation/browser-url'
import type { BrowserLoadError } from '#shared/browser/workspaces/browser-workspace-types'
import type { RemoteBrowserPageHandle } from '@/store/slices/browser/browser-slice-contract'
import { useAppStoreEntry } from '@/store/use-app-store-keys'

type RemotePage = Pick<RemoteBrowserPageHandle, 'environmentId' | 'remotePageId'>

// By the host's page id: the local row can be replaced while the tab opens.
const failures = new Map<string, BrowserLoadError>()
const listeners = createListenerSet()
const keyOf = (page: RemotePage): string => `${page.environmentId}\n${page.remotePageId}`

/** The tab was created blank, then its address failed to reach the host: the tab has to say so. */
export function noteRemoteBrowserFirstAddressFailed(
  page: RemotePage,
  url: string,
  error: unknown
): void {
  failures.set(keyOf(page), {
    code: 0,
    description: errorMessage(error),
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
