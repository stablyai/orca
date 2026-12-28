import {
  onAppSettings,
  readAppSettings
} from '../mobile-web-shell/bridge/app-page/page-app-settings'
import type { PendingHostCredentialCleanup } from './host-credential-cleanup'

/** Only the app holds credentials; a page shows which removals it could not finish. */
export function loadPendingHostCredentialCleanup(): Promise<PendingHostCredentialCleanup> {
  return Promise.resolve(
    readAppSettings()?.credentialCleanup ?? { ids: [], storageUnreadable: false }
  )
}

export function subscribePendingHostCredentialCleanup(listener: () => void): () => void {
  return onAppSettings(listener)
}
