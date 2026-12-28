import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import type { BrowserViewportOverride } from '../../../../shared/browser/workspaces/browser-workspace-types'
import { BrowserError } from '../../browser-error'
import { assertRemoteCliBrowserAccess } from '../../../runtime/desktop-browser-bridge/remote-cli-browser-scope'
import { beginViewportSetting, type ViewportAttempt } from '../../cdp/debugger/guest-cdp-metrics'
import { runDebuggerCommandWithTimeout } from '../../cdp/screencast/browser-screencast-debugger-command'
import * as cdp from '../../cdp/debugger/guest-cdp-command'
import {
  emitTouchEventsForMouseParams,
  touchEmulationParams
} from '../../cdp/input/guest-touch-emulation'
import type { BrowserManager } from '../../guest-lifecycle/manager/browser-manager'

export const AgentBrowserDevice = lazyZodSchema(() =>
  z.object({
    width: z.number().positive(),
    height: z.number().positive(),
    deviceScaleFactor: z.number().positive()
  })
)

type DeviceSize = z.infer<typeof AgentBrowserDevice>
export function parseAgentDevice(size: unknown, required: boolean): DeviceSize | undefined {
  const device = AgentBrowserDevice.safeParse(size)
  if (required && !device.success) {
    throw new BrowserError('browser_error', 'Invalid device dimensions')
  }
  return device.data
}

/** Sets (null resets) an agent's viewport; only `hold` callers keep it, as old viewers resend sizes on resize. */
export async function applyAgentViewport(
  browserManager: BrowserManager,
  guest: Electron.WebContents,
  target: { browserPageId: string; webContentsId: number },
  override: BrowserViewportOverride | null,
  options: { hold: boolean; device?: { live: boolean; identity: number } }
): Promise<void> {
  const registered =
    browserManager.getGuestWebContentsId(target.browserPageId) === target.webContentsId
  if (!registered || !options.hold) {
    const apply = async (attempt?: ViewportAttempt): Promise<void> => {
      await cdp.sendGuestViewportOverride(guest, override, attempt?.onMetricsApplied)
      if (attempt) {
        assertRemoteCliBrowserAccess(guest.id)
        attempt.touch = beginViewportSetting(guest, 'touch')
      }
      const mobile = override?.mobile === true
      const touch = 'Emulation.setTouchEmulationEnabled'
      await runDebuggerCommandWithTimeout(touch, () =>
        cdp.sendGuestCdpCommand(guest, touch, touchEmulationParams(mobile))
      )
      if (attempt) {
        assertRemoteCliBrowserAccess(guest.id)
        attempt.mouse = beginViewportSetting(guest, 'mouse')
      }
      const emitTouch = 'Emulation.setEmitTouchEventsForMouse'
      await runDebuggerCommandWithTimeout(emitTouch, () =>
        cdp.sendGuestCdpCommand(guest, emitTouch, emitTouchEventsForMouseParams(mobile))
      )
    }
    if (!registered || !override) {
      return apply()
    }
    const applied = await browserManager.viewports.applyTransientAgentViewport(
      target,
      override,
      apply
    )
    if (!applied) {
      throw new BrowserError('browser_error', 'The page was replaced or closed')
    }
    return
  }
  const errors: string[] = []
  const applied = override
    ? await browserManager.viewports.setViewportOverride(target.browserPageId, override, {
        source: 'agent',
        errors,
        device: options.device
      })
    : await browserManager.viewports.resetAgentViewport(target.browserPageId, errors)
  if (!applied) {
    throw new BrowserError('browser_error', errors[0] ?? 'Could not change the page viewport')
  }
}
