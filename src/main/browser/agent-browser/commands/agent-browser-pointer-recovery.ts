import type { WebContents } from 'electron'
import type { CdpPointerState } from '../../cdp/input/cdp-pointer-input'
import { GuestCdpInputPendingError } from '../../cdp/debugger/guest-cdp-input-scale'
import { sendGuestCdpCommand as send } from '../../cdp/debugger/guest-cdp-command'
import { activeRpcBrowserPagePicker } from '../session-routing/person-pick-hold'
export async function restoreFailedPointerInput(
  guest: WebContents,
  state: CdpPointerState,
  before: CdpPointerState,
  release: Record<string, unknown> | undefined,
  error: unknown
): Promise<void> {
  if (
    release &&
    release.buttons !== before.buttons &&
    activeRpcBrowserPagePicker() === 'person' &&
    error instanceof GuestCdpInputPendingError &&
    (await send(guest, 'Input.dispatchMouseEvent', {
      ...release,
      x: -1,
      y: -1
    }).then(
      () => true,
      () => false
    ))
  ) {
    Object.assign(state, { x: -1, y: -1 })
    error.message = 'The viewport changed; the released pointer was cancelled.'
  } else {
    Object.assign(state, before)
  }
}
