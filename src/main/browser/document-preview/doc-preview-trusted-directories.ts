import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import {
  isDocPreviewTrustedDirectory,
  isSameDocPreviewTrustedDirectory,
  type DocPreviewTrustedDirectory
} from '../../../shared/document-preview/doc-preview-trusted-directory'

export type DocPreviewTrustStore = {
  getSettings(): Pick<GlobalSettings, 'docPreviewTrustedDirectories'>
  updateSettings(
    updates: Pick<GlobalSettings, 'docPreviewTrustedDirectories'>,
    options?: { notifyListeners?: boolean }
  ): unknown
}

function readTrustedDirectories(store: DocPreviewTrustStore): DocPreviewTrustedDirectory[] {
  const stored = store.getSettings().docPreviewTrustedDirectories
  return Array.isArray(stored) ? stored.filter(isDocPreviewTrustedDirectory) : []
}

/** Remembered folders for one serving host; the grant registry still checks each against its own request base. */
export function docPreviewTrustedDirectoriesForEnvironment(
  store: DocPreviewTrustStore,
  environmentId: string
): DocPreviewTrustedDirectory[] {
  return readTrustedDirectories(store).filter((entry) => entry.environmentId === environmentId)
}

export function rememberDocPreviewTrustedDirectory(
  store: DocPreviewTrustStore,
  entry: DocPreviewTrustedDirectory
): void {
  const current = readTrustedDirectories(store)
  if (current.some((existing) => isSameDocPreviewTrustedDirectory(existing, entry))) {
    return
  }
  store.updateSettings(
    { docPreviewTrustedDirectories: [...current, entry] },
    { notifyListeners: true }
  )
}

export function forgetDocPreviewTrustedDirectory(
  store: DocPreviewTrustStore,
  entry: unknown
): boolean {
  if (!isDocPreviewTrustedDirectory(entry)) {
    return false
  }
  const current = readTrustedDirectories(store)
  const next = current.filter((existing) => !isSameDocPreviewTrustedDirectory(existing, entry))
  if (next.length === current.length) {
    return false
  }
  store.updateSettings({ docPreviewTrustedDirectories: next }, { notifyListeners: true })
  return true
}
