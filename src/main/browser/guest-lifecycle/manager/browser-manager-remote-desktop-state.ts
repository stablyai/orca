// Orca Cloud: the remote desktop guest a cloud sandbox's desktop tab binds, and its cleanup per tab.
// A layer of its own so the manager's upstream state class carries no cloud members.
import { BrowserManagerViewportScrollState } from './viewport/browser-manager-viewport-scroll-state'

export abstract class BrowserManagerRemoteDesktopState extends BrowserManagerViewportScrollState {
  protected abstract setupRemoteDesktopGuest(
    browserTabId: string,
    guest: Electron.WebContents
  ): void
  protected readonly remoteDesktopCleanupByTabId = new Map<string, () => void>()
}
