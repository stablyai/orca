import { z } from 'zod'
import { applyAgentViewport } from './agent-browser-viewport'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import type { BrowserMouseModifier } from '../../cdp/input/cdp-pointer-targets'
import { BrowserError } from '../../browser-error'
import {
  normalizeCdpMouseButton,
  cdpPointerButtonMask,
  cdpMouseModifierMask,
  resolveMobileTouchClickPoint
} from '../../cdp/input/cdp-pointer-targets'
import { acquireElectronDebugger } from '../../cdp/debugger/electron-debugger-lease'
import {
  assertExpectedPageUrlForStep,
  runWithoutExpectedPageUrl
} from '../../cdp/input/browser-expected-page-url'
import { sendGuestCdpCommand } from '../../cdp/debugger/guest-cdp-command'
import { touchEmulationParams } from '../../cdp/input/guest-touch-emulation'
import { assertRemoteCliBrowserAccess } from '../../../runtime/desktop-browser-bridge/remote-cli-browser-scope'
import { forgetRemoteCliHeldMousePress } from '../../routing/input-ownership/remote-cli-page-admission'
import { AgentBrowserBridgePointerCommands } from './agent-browser-bridge-pointer-commands'
import { agentBrowserSetMediaArguments } from '../protocol/agent-browser-set-media-arguments'
import { forgetBrowserGuestInputGestures } from '../../guest-lifecycle/input/browser-guest-input-gesture'
import { assertFinitePointerValues, cdpPointerStateFor } from '../../cdp/input/cdp-pointer-input'
import { activeRpcBrowserPagePicker } from '../session-routing/person-pick-hold'
import { assertUploadFilesExist } from '../../cdp/input/browser-upload-files'
import { noteInjectedRightPress } from '../../guest-lifecycle/input/browser-guest-context-menu-target'

const AgentBrowserDevice = lazyZodSchema(() =>
  z.object({
    width: z.number().positive(),
    height: z.number().positive(),
    deviceScaleFactor: z.number().positive()
  })
)

export abstract class AgentBrowserBridgeMouseCommands extends AgentBrowserBridgePointerCommands {
  async mouseClick(
    x: number,
    y: number,
    button?: string,
    worktreeId?: string,
    browserPageId?: string,
    radius?: number,
    modifiers?: BrowserMouseModifier[]
  ): Promise<unknown> {
    return this.enqueuePageAction(
      worktreeId,
      browserPageId,
      async (_sessionName, target) => {
        const wc = this.getWebContents(target.webContentsId)
        if (!wc || wc.isDestroyed()) {
          throw new BrowserError(
            'browser_tab_not_found',
            `Browser page ${target.browserPageId} is no longer available`
          )
        }
        assertFinitePointerValues({ x, y })
        const cdpButton = normalizeCdpMouseButton(button)
        const buttons = cdpPointerButtonMask(cdpButton)
        const cdpModifiers = cdpMouseModifierMask(modifiers)
        const lease = acquireElectronDebugger(wc)
        let releaseFocusGuard = (): void => {}
        try {
          await this.waitForPagePaint(wc, target.webContentsId)
          await this.browserManager.showAgentPointer(wc, { type: 'mouseMoved', x, y })
          // Only a phone's tap (it sends a radius) can focus its target while hit testing.
          if (radius !== undefined) {
            releaseFocusGuard = await this.focusPageForPress(wc, target.webContentsId)
          }
          // Hit testing can activate an element; recheck access and held buttons before touching the page.
          assertRemoteCliBrowserAccess(target.webContentsId)
          assertExpectedPageUrlForStep()
          const state = cdpPointerStateFor(wc, activeRpcBrowserPagePicker())
          const heldButtons = state.buttons
          if ((heldButtons & buttons) !== 0) {
            throw new BrowserError(
              'invalid_argument',
              `Mouse button ${cdpButton} is already pressed; release it before clicking.`
            )
          }
          // A DOM-activated tap fires no guest input event, so credit it before it can open a link.
          const creditClick = (): void => {
            this.browserManager.creditPageInput(target.webContentsId)
            forgetBrowserGuestInputGestures(wc)
          }
          if (radius !== undefined) {
            creditClick()
          }
          const point =
            cdpButton === 'left'
              ? // DOM activation drops modifiers; let CDP dispatch modifier clicks.
                await resolveMobileTouchClickPoint(wc.debugger, x, y, radius, cdpModifiers === 0)
              : { x, y, adjusted: false, handled: false }
          const pressPointer = { type: 'mousePressed', x: point.x, y: point.y }
          if (point.handled) {
            // Mobile-emulated guests can ignore CDP clicks, so hit testing already activated the control.
            await this.browserManager.showAgentPointer(wc, pressPointer)
          } else {
            // Hit testing awaits the page; recheck the URL before sending the initial move.
            assertExpectedPageUrlForStep()
            await sendGuestCdpCommand(wc, 'Input.dispatchMouseEvent', {
              type: 'mouseMoved',
              x: point.x,
              y: point.y,
              button: state.button,
              buttons: heldButtons,
              modifiers: cdpModifiers
            })
            // The page's pointer is here now, even if the guard refuses the press.
            state.x = point.x
            state.y = point.y
            if (radius === undefined) {
              // Guard at the press: a hidden page answers the move slowly, and a guard taken before
              // it misses an IME composition the user starts meanwhile (#60396).
              releaseFocusGuard = await this.focusPageForPress(wc, target.webContentsId)
              assertRemoteCliBrowserAccess(target.webContentsId)
              // A refused click must leave the person's earlier input in the page as it was.
              creditClick()
            }
            // Not awaited: its viewport read would reopen the gap between the guard and the press.
            void this.browserManager.showAgentPointer(wc, pressPointer).catch(() => {})
            assertExpectedPageUrlForStep()
            if (cdpButton === 'right') {
              noteInjectedRightPress(wc, 'mousePressed')
            }
            await sendGuestCdpCommand(wc, 'Input.dispatchMouseEvent', {
              type: 'mousePressed',
              x: point.x,
              y: point.y,
              button: cdpButton,
              buttons: heldButtons | buttons,
              modifiers: cdpModifiers,
              clickCount: 1
            })
            try {
              assertExpectedPageUrlForStep()
              if (cdpButton === 'right') {
                noteInjectedRightPress(wc, 'mouseReleased')
              }
              await sendGuestCdpCommand(wc, 'Input.dispatchMouseEvent', {
                type: 'mouseReleased',
                x: point.x,
                y: point.y,
                button: cdpButton,
                buttons: heldButtons,
                modifiers: cdpModifiers,
                clickCount: 1
              })
            } catch (error) {
              // Cancel with button:'none' off-frame so a capturing button on the new route never fires click.
              if (cdpButton === 'right') {
                noteInjectedRightPress(wc, 'mouseReleased')
              }
              await runWithoutExpectedPageUrl(async () => {
                await sendGuestCdpCommand(wc, 'Input.dispatchMouseEvent', {
                  type: 'mouseReleased',
                  x: -1,
                  y: -1,
                  button: 'none',
                  buttons: heldButtons,
                  modifiers: cdpModifiers,
                  clickCount: 0
                })
                if (heldButtons === 0) {
                  // Release any pointer capture taken on pointerdown without firing click.
                  await sendGuestCdpCommand(wc, 'Input.dispatchMouseEvent', {
                    type: 'mouseMoved',
                    x: -1,
                    y: -1,
                    button: 'none',
                    buttons: 0,
                    modifiers: cdpModifiers
                  })
                }
              })
                .then(() => forgetRemoteCliHeldMousePress(target.webContentsId, cdpButton))
                .catch(() => {})
              throw error
            }
          }
          state.x = point.x
          state.y = point.y
          return {
            clicked: {
              x: point.x,
              y: point.y,
              button: cdpButton,
              adjusted: point.adjusted,
              handled: point.handled
            }
          }
        } finally {
          releaseFocusGuard()
          lease.release()
        }
      },
      { ensureSession: false }
    )
  }

  /** A viewer's file drag, with files it staged on this host. */
  async dropFiles(
    x: number,
    y: number,
    files: string[],
    worktreeId?: string,
    browserPageId?: string
  ): Promise<{ dropped: number }> {
    return this.enqueuePageAction(
      worktreeId,
      browserPageId,
      async (_sessionName, target) => {
        assertFinitePointerValues({ x, y })
        await assertUploadFilesExist(files)
        const wc = this.requireTargetWebContents(target)
        const lease = acquireElectronDebugger(wc)
        try {
          await this.waitForPagePaint(wc, target.webContentsId)
          const data = { items: [], files, dragOperationsMask: 1 }
          for (const type of ['dragEnter', 'dragOver', 'drop']) {
            assertExpectedPageUrlForStep()
            await sendGuestCdpCommand(wc, 'Input.dispatchDragEvent', { type, x, y, data })
          }
          return { dropped: files.length }
        } finally {
          lease.release()
        }
      },
      { ensureSession: false, blockFileChooser: false }
    )
  }

  async find(
    locator: string,
    value: string,
    action: string,
    text?: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<unknown> {
    const run = async (sessionName: string): Promise<unknown> => {
      const args = ['find', locator, value, action]
      if (text) {
        args.push(text)
      }
      return await this.execAgentBrowser(sessionName, args)
    }
    // `text` reads the element; every other find action acts on it.
    return action === 'text'
      ? this.enqueueTargetedCommand(worktreeId, browserPageId, run)
      : this.enqueuePageAction(worktreeId, browserPageId, run)
  }

  async setDevice(name: string, worktreeId?: string, browserPageId?: string): Promise<unknown> {
    return this.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName, target) => {
      const result = await this.execAgentBrowser(sessionName, ['set', 'device', name])
      const wc = this.requireTargetWebContents(target)
      // agent-browser sets only metrics and user agent; without touch the page still reports pointer: fine.
      const mobile =
        typeof result === 'object' &&
        result !== null &&
        'mobile' in result &&
        result.mobile === true
      const device = AgentBrowserDevice.safeParse(result)
      if (!device.success) {
        await sendGuestCdpCommand(
          wc,
          'Emulation.setTouchEmulationEnabled',
          touchEmulationParams(mobile)
        )
        return result
      }
      // Like `viewport`: Orca adds touch and the pane holds the size, but the device's user agent stays.
      const override = {
        width: device.data.width,
        height: device.data.height,
        deviceScaleFactor: device.data.deviceScaleFactor,
        mobile
      }
      // Held like `viewport`, but the page keeps the device's own user agent.
      await applyAgentViewport(this.browserManager, wc, target, override, {
        hold: true,
        keepUserAgent: true
      })
      return result
    })
  }

  async setOffline(state?: string, worktreeId?: string, browserPageId?: string): Promise<unknown> {
    return this.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) => {
      const args = ['set', 'offline']
      if (state) {
        args.push(state)
      }
      return await this.execAgentBrowser(sessionName, args)
    })
  }

  async setHeaders(
    headersJson: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<unknown> {
    return this.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) => {
      return await this.execAgentBrowser(sessionName, ['set', 'headers', headersJson])
    })
  }

  async setCredentials(
    user: string,
    pass: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<unknown> {
    return this.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) => {
      return await this.execAgentBrowser(sessionName, ['set', 'credentials', user, pass])
    })
  }

  async setMedia(
    colorScheme?: string,
    reducedMotion?: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<unknown> {
    const args = agentBrowserSetMediaArguments(colorScheme, reducedMotion)
    return this.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) => {
      return await this.execAgentBrowser(sessionName, args)
    })
  }
}
