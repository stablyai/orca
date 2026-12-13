import {
  executeGrabScript,
  grabDocumentScope,
  type GrabDocumentScope
} from './grab-guest-execution'
import { GRAB_GUEST_ARM_SCRIPT } from './grab-guest-script'
import type { BrowserGrabLabelAvoidArea } from '../../../shared/browser/element-grab/browser-grab-types'

export function runGrabOverlayScript(
  guest: Electron.WebContents,
  mode: 'arm' | 'teardown',
  signal?: AbortSignal,
  scope = grabDocumentScope(guest)
): Promise<boolean | null> {
  return executeGrabScript(guest, mode === 'arm' ? GRAB_GUEST_ARM_SCRIPT : '', {
    signal,
    scope,
    overlayControl: mode === 'arm',
    clean: mode === 'teardown'
  })
}

export async function sendGrabLabelAvoidArea(
  guest: Electron.WebContents,
  area: BrowserGrabLabelAvoidArea | null,
  scope?: GrabDocumentScope
): Promise<boolean> {
  if (guest.isDestroyed()) {
    return false
  }
  return (
    (await executeGrabScript(guest, '', {
      background: true,
      scope,
      overlayAction: { action: 'setLabelAvoidArea', argument: area }
    })) === true
  )
}
