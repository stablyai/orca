import {
  applyBackgroundActivationPolicy,
  applyServeDesktopWindowActivationPolicy
} from '../../window/activation/foreground-activation-policy'
import {
  appWindowByKey,
  fullAppWindows,
  hasFullTrustWindow,
  onAppWindowsChanged,
  type AppWindowsChangeEvent
} from '../../window/app-window-registry'
import { installDesktopWindowOwnershipAdapter } from '../../window/ownership/desktop-window-ownership-adapter'
import { appWindowList } from '../../window/window-list/app-window-list-coordinator'
import { mainProcessState as state } from '../main-process-state'
import { abortMainProcessQuit } from '../quit/main-process-quit'

type RuntimeService = NonNullable<typeof state.core.runtime>

export function installProcessWindowOwnershipAdapter(runtime: RuntimeService): void {
  installDesktopWindowOwnershipAdapter({
    runtime,
    nativeSettings: state.nativeSettings,
    isQuitting: () => state.isQuitting,
    onQuitAborted: abortMainProcessQuit,
    getKeybindings: () => state.core.keybindings?.getOverrides()
  })
}

/**
 * Serve shows a desktop window only on activation; wire multi-window then so headless serve keeps
 * no-window ports (#72245). Serve neither restores nor saves the profile's window list: desktop owns it.
 */
export function installWindowOwnershipOnFirstServeWindow(runtime: RuntimeService): void {
  const unsubscribe = onAppWindowsChanged((event) => {
    if (event.type !== 'registered' || event.entry.kind !== 'main') {
      return
    }
    unsubscribe()
    // Install inside this dispatch: listeners added now still see main's registration, as on desktop.
    installProcessWindowOwnershipAdapter(runtime)
    onAppWindowsChanged(followServePopOutWindow)
  })
}

// Main's opener and close handler already cover main itself.
function followServePopOutWindow(change: AppWindowsChangeEvent): void {
  const { type, entry } = change
  if (entry.trust !== 'full' || entry.kind === 'main') {
    return
  }
  if (type === 'registered') {
    if (fullAppWindows().length === 1) {
      applyServeDesktopWindowActivationPolicy({ warn: console.warn })
    }
    return
  }
  if (!appWindowByKey(entry.windowKey)) {
    appWindowList.forgetUntrackedWindow(entry.windowKey)
  }
  if (!hasFullTrustWindow()) {
    applyBackgroundActivationPolicy({ serveWithoutDesktopWindow: true, warn: console.warn })
  }
}
