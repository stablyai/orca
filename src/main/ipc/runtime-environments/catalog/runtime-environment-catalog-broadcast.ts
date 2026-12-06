import { BrowserWindow } from 'electron'
import { RUNTIME_ENVIRONMENT_CATALOG_CHANGED_CHANNEL } from '../../../../shared/remote-runtime/host-catalog/runtime-environment-catalog-channel'

const catalogChangedListeners = new Set<() => void>()

export function onRuntimeEnvironmentCatalogChanged(listener: () => void): () => void {
  catalogChangedListeners.add(listener)
  return () => {
    catalogChangedListeners.delete(listener)
  }
}

export function notifyRuntimeEnvironmentCatalogChanged(): void {
  for (const listener of catalogChangedListeners) {
    try {
      listener()
    } catch (error) {
      console.warn('[runtime-environments] Catalog change listener failed:', error)
    }
  }
}

export function publishRuntimeEnvironmentCatalogChanged(): void {
  notifyRuntimeEnvironmentCatalogChanged()
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed()) {
      continue
    }
    try {
      window.webContents.send(RUNTIME_ENVIRONMENT_CATALOG_CHANGED_CHANNEL)
    } catch {
      // A renderer can disappear between isDestroyed() and send().
    }
  }
}
