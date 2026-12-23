import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { translateHostAccessLinkError } from '@/lib/remote-pairing/remote-pairing-copy'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { appStoreActions } from '@/store/actions'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import type { RemotePairDeepLinkPayload } from '../../../../shared/remote-runtime/pairing/pairing-deep-link'
import { useAppStore } from '../../store'

/** Opens the prefilled add-server dialog; the user still has to confirm before anything is saved. */
export function handleRemotePairDeepLink(payload: RemotePairDeepLinkPayload): void {
  if (!payload.ok) {
    toast.error(translateHostAccessLinkError(payload.kind, translate))
    return
  }
  appStoreActions.setRemotePairPrefill({
    accessLink: payload.accessLink,
    name: payload.name,
    source: payload.source
  })
  appStoreActions.openSettingsTarget({
    pane: 'servers',
    repoId: null,
    intent: 'add-remote-orca-server'
  })
  appStoreActions.openSettingsPage()
}

function pullRemotePair(): void {
  void window.api.ui
    .consumePendingRemotePair()
    .then((payload) => {
      if (payload) {
        handleRemotePairDeepLink(payload)
      }
    })
    .catch((error: unknown) => console.error('Failed to open the remote pairing link:', error))
}

/** Main holds an `orca://pair` link until the main window can show the prefilled Add server dialog. */
export function registerRemotePairDeepLinkIpcBridge(unsubs: (() => void)[]): void {
  // Only the main window owns Settings and the pending-link pull; secondary windows must not consume it.
  if (!isMainWindow()) {
    return
  }
  if (!useAppStore.getState().workspaceSessionReady) {
    const unsubscribe = subscribeAppStoreKeys(['workspaceSessionReady'], () => {
      if (useAppStore.getState().workspaceSessionReady) {
        unsubscribe()
        registerRemotePairDeepLinkIpcBridge(unsubs)
      }
    })
    unsubs.push(unsubscribe)
    return
  }
  let disposed = false
  unsubs.push(() => {
    disposed = true
  })
  unsubs.push(
    window.api.ui.onRemotePairPending(() => {
      if (!disposed) {
        pullRemotePair()
      }
    })
  )
  pullRemotePair()
}
