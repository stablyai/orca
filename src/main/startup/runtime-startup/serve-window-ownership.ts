import {
  applyBackgroundActivationPolicy,
  applyServeDesktopWindowActivationPolicy
} from '../../window/activation/foreground-activation-policy'
import {
  isFullAppWindowKind,
  appWindowByKey,
  fullAppWindows,
  hasFullTrustWindow,
  onAppWindowsChanged,
  type AppWindowsChangeEvent
} from '../../window/app-window-registry'
import { installDesktopWindowOwnershipAdapter } from '../../window/ownership/desktop-window-ownership-adapter'
import { resumeRuntimeWindowTracking } from '../../window/runtime-window-lifecycle'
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
    onAppWindowsChanged((change) => followServePopOutWindow(runtime, change))
  })
}

// Main's opener and close handler already cover main itself.
function followServePopOutWindow(runtime: RuntimeService, change: AppWindowsChangeEvent): void {
  const { type, entry } = change
  if (!isFullAppWindowKind(entry.kind) || entry.kind === 'main') {
    return
  }
  if (type === 'registered') {
    // e.g. `orca open --new-window` after every window closed: nothing else re-arms runtime delivery.
    resumeRuntimeWindowTracking(runtime)
    if (fullAppWindows().length === 1) {
      // Ownership decides focus once the move commits; dock.show() would activate Orca before that.
      applyServeDesktopWindowActivationPolicy({ warn: console.warn, background: true })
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
