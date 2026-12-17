import type { BrowserWindow } from 'electron'
import {
  applyBackgroundActivationPolicy,
  applyServeDesktopWindowActivationPolicy
} from '../../window/activation/foreground-activation-policy'
import {
  fullAppWindows,
  hasFullTrustWindow,
  onAppWindowsChanged
} from '../../window/app-window-registry'
import { installDesktopWindowOwnershipAdapter } from '../../window/ownership/desktop-window-ownership-adapter'
import { appWindowList } from '../../window/window-list/app-window-list-coordinator'
import { mainProcessState as state } from '../main-process-state'
import { abortMainProcessQuit } from '../quit/main-process-quit'

type RuntimeService = NonNullable<typeof state.core.runtime>

export function installDesktopWindowOwnership(
  runtime: RuntimeService,
  profileDirectory: string
): void {
  installDesktopWindowOwnershipAdapter({
    runtime,
    nativeSettings: state.nativeSettings,
    isQuitting: () => state.isQuitting,
    onQuitAborted: abortMainProcessQuit,
    getKeybindings: () => state.core.keybindings?.getOverrides()
  })
  // Subscribe synchronously and start the async read off the primary window's critical path.
  const windowListReady = appWindowList.initialize(profileDirectory)
  void runtime.windowOwnership.beginRestore(windowListReady)
}

export function restoreSecondaryWindowsAfterPrimary(win: BrowserWindow): void {
  // Restore filters and secondary openers were registered before launch; drop claims for any window that did not open.
  void appWindowList
    .restoreSecondaryWindowsAfterPrimary(win, {
      onComplete: async () => {
        await state.core.runtime?.windowOwnership.finishRestore()
      }
    })
    .catch((error) => {
      console.warn('[window-list] Secondary window restore failed:', error)
      void state.core.runtime?.windowOwnership.finishRestore()
    })
}

/** Serve shows a desktop window only on activation; wire multi-window then so headless serve keeps no-window ports (#72245). */
export function installWindowOwnershipOnFirstServeWindow(
  runtime: RuntimeService,
  profileDirectory: string
): void {
  const unsubscribe = onAppWindowsChanged((event) => {
    if (event.type !== 'registered' || event.entry.kind !== 'main') {
      return
    }
    unsubscribe()
    // Install inside this dispatch: listeners added now still see main's registration, as on desktop.
    installDesktopWindowOwnership(runtime, profileDirectory)
    restoreSecondaryWindowsAfterPrimary(event.entry.window)
    syncServeActivationPolicyWithSecondaryWindows()
  })
}

/** Serve keeps its Dock tile while any desktop window is open; main's opener and close handler cover main itself. */
function syncServeActivationPolicyWithSecondaryWindows(): void {
  onAppWindowsChanged(({ type, entry }) => {
    if (entry.trust !== 'full' || entry.kind === 'main') {
      return
    }
    if (type === 'registered') {
      if (fullAppWindows().length === 1) {
        applyServeDesktopWindowActivationPolicy({ warn: console.warn })
      }
    } else if (!hasFullTrustWindow()) {
      applyBackgroundActivationPolicy({ serveWithoutDesktopWindow: true, warn: console.warn })
    }
  })
}
