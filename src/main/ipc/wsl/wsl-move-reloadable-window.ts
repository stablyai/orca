/** The app window as the WSL move's write hold reloads it (wsl-move-window-write-hold.ts). */
import type { FanoutEventSource } from '../../runtime/events/event-listener-fanout'
import type { WebContents } from 'electron'
import { addFanoutListeners } from '../../runtime/events/event-listener-fanout'
import type { Store } from '../../persistence/loading-store/store'
import {
  askWindowForUnsavedFiles,
  askWindowToLockTyping,
  unlockWindowTyping
} from '../../window/renderer-relays/wsl-move-typing-lock'
import type { WslMoveReloadableWindow } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-window-write-hold'

// Chromium's code for a load another one replaced; that one still ends in an event.
const ERR_ABORTED = -3

/**
 * Settings cannot restore its page, so a reload from it would open General (and keep reopening
 * there on launch); land on the workspace view, which the move already focused on its projects.
 */
export function leaveSettingsForWslMoveReload(ui: Pick<Store, 'getUI' | 'updateUI'>): void {
  if (ui.getUI().activeView === 'settings') {
    ui.updateUI({ activeView: 'terminal' })
  }
}

export function wslMoveReloadableWindow(
  contents: WebContents,
  replies: FanoutEventSource
): WslMoveReloadableWindow {
  return {
    isDestroyed: () => contents.isDestroyed(),
    reload: () => contents.reload(),
    lockAndSave: (reason) => askWindowToLockTyping(replies, contents, reason),
    unsavedFiles: (reason) => askWindowForUnsavedFiles(replies, contents, reason),
    unlock: () => unlockWindowTyping(contents),
    allowUnload: () => {
      const allow = (event: Electron.Event): void => event.preventDefault()
      contents.on('will-prevent-unload', allow)
      return () => contents.removeListener('will-prevent-unload', allow)
    },
    onPageLeft: (listener: () => void) => {
      const onNavigation = (event: { isMainFrame: boolean; isSameDocument: boolean }): void => {
        if (event.isMainFrame && !event.isSameDocument) {
          listener()
        }
      }
      contents.on('did-start-navigation', onNavigation)
      const release = addFanoutListeners(contents, ['render-process-gone', 'destroyed'], listener)
      return () => {
        release()
        contents.removeListener('did-start-navigation', onNavigation)
      }
    },
    onLoadedOrGone: (listener: () => void) => {
      // A crashed page has nothing stale left to save, and must not hold up the other windows.
      const release = addFanoutListeners(
        contents,
        ['did-finish-load', 'render-process-gone', 'destroyed'],
        listener
      )
      const onFailedLoad = (
        _event: Electron.Event,
        errorCode: number,
        _description: string,
        _url: string,
        isMainFrame: boolean
      ): void => {
        if (isMainFrame && errorCode !== ERR_ABORTED) {
          listener()
        }
      }
      contents.on('did-fail-load', onFailedLoad)
      return () => {
        release()
        contents.removeListener('did-fail-load', onFailedLoad)
      }
    }
  }
}
