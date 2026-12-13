import { captureCloudShareDeepLinks } from '../../hosted-sandbox/cloud-share-deep-link'
import { mainProcessState as state } from '../main-process-state'
import { forwardOrcaCloudReturnLinks } from './orca-cloud-return-links'
import { installCloudAccountReadState } from '../../cloud-workspaces/install-cloud-account-read-state'

/**
 * Orca Cloud links in a second instance's argv. True when a team share link took the launch: it
 * opens in the browser, so bouncing through the Orca window first is noise.
 */
function captureOrcaCloudActivationLinks(argv: readonly string[]): boolean {
  if (captureCloudShareDeepLinks(argv)) {
    return true
  }
  state.cloudWorkspaceLinks.capture(argv, (link) => {
    state.mainWindow?.webContents.send('ui:openCloudWorkspaceLink', link)
  })
  forwardOrcaCloudReturnLinks(argv, state.mainWindow)
  return false
}

/** Orca Cloud links on the first launch's argv; the renderer pulls a workspace link on mount. */
function captureOrcaCloudLaunchLinks(argv: readonly string[]): void {
  captureCloudShareDeepLinks(argv)
  state.cloudWorkspaceLinks.capture(argv)
}

/** Wraps desktop activation so Orca Cloud links in its argv are handled first (a share link ends it). */
function guardDesktopActivation(
  activate: (argv?: readonly string[]) => void
): (argv?: readonly string[]) => void {
  return (argv = []) => {
    if (!captureOrcaCloudActivationLinks(argv)) {
      activate(argv)
    }
  }
}

/** One import for src/main/index.ts, which sits at its line budget. */
export const orcaCloudMain = {
  /** Sign-out clears the signed-out account's sleeping-workspace reader key (desktop keychain). */
  installAccountReadState: installCloudAccountReadState,
  guardActivation: guardDesktopActivation,
  captureLaunch: captureOrcaCloudLaunchLinks
}
