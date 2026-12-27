import { app } from 'electron'
import { macCoordinationRoot } from '../../../shared/remote-runtime/serve-supervisor/serve-bundle-coordination'
import { isSameUserDataPathAsync } from '../../../shared/remote-runtime/serve-supervisor/serve-user-data-path'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'
import { appWindows } from '../../window/app-window-registry'
import { isOrcadSidecarLaunch } from '../../window/activation/foreground-activation-policy'
import {
  createDesktopHandoff,
  desktopHandoffArguments
} from '../../window/activation/macos-desktop-handoff'
import { mainProcessState as state } from '../main-process-state'
import { isQuittingOrUpdating } from '../quit/installed-bundle-restart'

/** `open`: a link or document. `activate`: AppKit activation, which a starting server also gets on its own. */
export type MacOpenOrigin = 'open' | 'activate'

const requestDesktopHandoff = createDesktopHandoff({
  // A quitting sidecar still forwards the user's open.
  canHandOff: () => isOrcadSidecarLaunch() || !isQuittingOrUpdating(),
  drainArguments: () => desktopHandoffArguments(state)
})

/** Takes an activation that belongs to the desktop app's profile, not to this sidecar's or server's own. */
export function takeOpenForDesktopApp(origin?: MacOpenOrigin): boolean {
  // The sidecar’s throwaway profile must never become the user’s window.
  if (isOrcadSidecarLaunch()) {
    requestDesktopHandoff()
    return true
  }
  if (
    !origin ||
    !state.isServeMode ||
    process.platform !== 'darwin' ||
    !app.isPackaged ||
    appWindows().length > 0
  ) {
    return false
  }
  const gate = state.desktopActivationGate
  const fromStartup = origin === 'activate' && gate?.getState() === 'initializing'
  void isOnDesktopProfile().then((onDesktopProfile) => {
    if (onDesktopProfile) {
      gate?.requestActivation()
    } else if (!fromStartup) {
      requestDesktopHandoff()
    }
  })
  return true
}

let desktopProfileMatch: Promise<boolean> | undefined

// One shared promise, so the opens of one batch settle together and launch the desktop once.
function isOnDesktopProfile(): Promise<boolean> {
  desktopProfileMatch ??= isSameUserDataPathAsync(
    getCanonicalUserDataPath(),
    macCoordinationRoot(app.getPath('home')),
    'darwin'
  )
  return desktopProfileMatch
}
