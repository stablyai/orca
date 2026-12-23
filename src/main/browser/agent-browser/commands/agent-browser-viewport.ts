import { BrowserWindow, WebContentsView } from 'electron'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import type { BrowserViewportOverride } from '../../../../shared/browser/workspaces/browser-workspace-types'
import { BrowserError } from '../../browser-error'
import { assertRemoteCliBrowserAccess } from '../../../runtime/desktop-browser-bridge/remote-cli-browser-scope'
import { beginViewportSetting, type ViewportAttempt } from '../../cdp/debugger/guest-cdp-metrics'
import { runDebuggerCommandWithTimeout } from '../../cdp/screencast/browser-screencast-debugger-command'
import * as cdp from '../../cdp/debugger/guest-cdp-command'
import { touchEmulationParams } from '../../cdp/input/guest-touch-emulation'
import type { BrowserManager } from '../../guest-lifecycle/manager/browser-manager'

export const AgentBrowserDevice = lazyZodSchema(() =>
  z.object({
    width: z.number().positive(),
    height: z.number().positive(),
    deviceScaleFactor: z.number().positive()
  })
)

// Native popups can share their window with an origin bar. Restore only the page's bounds.
export function agentViewportBounds(guest: Electron.WebContents): Electron.Rectangle | undefined {
  if (guest.getType() === 'webview') {
    return undefined
  }
  const host = BrowserWindow.fromWebContents(guest)
  const view = host?.contentView.children.find(
    (child) => child instanceof WebContentsView && child.webContents === guest
  )
  return view?.getBounds() ?? host?.getContentBounds()
}

/** Sets (null resets) an agent's viewport; only `hold` callers keep it, as old viewers resend sizes on resize. */
export async function applyAgentViewport(
  browserManager: BrowserManager,
  guest: Electron.WebContents,
  target: { browserPageId: string; webContentsId: number },
  override: BrowserViewportOverride | null,
  options: { hold: boolean; keepUserAgent?: boolean }
): Promise<void> {
  const registered =
    browserManager.getGuestWebContentsId(target.browserPageId) === target.webContentsId
  if (!registered || !options.hold) {
    const apply = async (attempt?: ViewportAttempt): Promise<void> => {
      if (attempt && cdp.viewerOwnsViewport(guest)) {
        attempt.deferred = true
      } else {
        await cdp.sendGuestViewportOverride(guest, override, attempt?.onMetricsApplied)
      }
      if (attempt) {
        assertRemoteCliBrowserAccess(guest.id)
        attempt.touch = beginViewportSetting(guest, 'touch')
      }
      const touch = 'Emulation.setTouchEmulationEnabled'
      await runDebuggerCommandWithTimeout(touch, () =>
        cdp.sendGuestCdpCommand(guest, touch, touchEmulationParams(override?.mobile === true))
      )
    }
    if (!registered || !override) {
      return apply()
    }
    const applied = await browserManager.applyTransientAgentViewport(target, override, apply)
    if (!applied) {
      throw new BrowserError('browser_error', 'The page was replaced or closed')
    }
    return
  }
  const errors: string[] = []
  const applied = override
    ? await browserManager.setViewportOverride(target.browserPageId, override, {
        source: 'agent',
        errors,
        keepUserAgent: options.keepUserAgent
      })
    : await browserManager.resetAgentViewport(target.browserPageId, errors)
  if (!applied) {
    throw new BrowserError('browser_error', errors[0] ?? 'Could not change the page viewport')
  }
}
