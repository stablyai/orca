import { BrowserError } from '../../browser-error'
import { commitGuestMouseEvent, sendGuestCdpCommand } from '../../cdp/debugger/guest-cdp-command'
import {
  cdpMouseModifierMask,
  type BrowserMouseModifier,
  normalizeCdpMouseButton,
  cdpPointerButtonMask,
  resolveMobileTouchClickPoint
} from '../../cdp/input/cdp-pointer-targets'
import { assertFinitePointerValues, cdpPointerStateFor } from '../../cdp/input/cdp-pointer-input'
import { acquireElectronDebugger } from '../../cdp/debugger/electron-debugger-lease'
import {
  assertExpectedPageUrlForStep,
  runWithoutExpectedPageUrl
} from '../../cdp/input/browser-expected-page-url'
import { noteInjectedRightPress } from '../../guest-lifecycle/input/browser-guest-context-menu-target'
import { activeRpcBrowserPagePicker } from '../session-routing/person-pick-hold'
import {
  type StreamedBrowserClipboardCaptureOption,
  armViewerClipboardCapture,
  beginActiveViewerClipboardCapture
} from '../../guest-lifecycle/input/browser-streamed-clipboard-rpc'
import { isCrossSiteFrameUnderPointer } from '../../cdp/input/cross-site-frame-pointer-route'
import { assertRemoteCliBrowserAccess } from '../../../runtime/desktop-browser-bridge/remote-cli-browser-scope'
import { forgetRemoteCliHeldMousePress } from '../../routing/input-ownership/remote-cli-page-admission'
import { forgetBrowserGuestInputGestures } from '../../guest-lifecycle/input/browser-guest-input-gesture'
import type { AgentBrowserCommandExecutor } from '../command-queue/agent-browser-command-executor'
import { waitForPagePaint, focusPageForPress } from './agent-browser-page-input'

export class AgentBrowserMouseClickCommands {
  constructor(
    private readonly executor: Pick<
      AgentBrowserCommandExecutor,
      'browserManager' | 'enqueuePageAction' | 'getWebContents'
    >
  ) {}

  async mouseClick(
    x: number,
    y: number,
    button?: string,
    worktreeId?: string,
    browserPageId?: string,
    radius?: number,
    modifiers?: BrowserMouseModifier[],
    captureClipboard?: StreamedBrowserClipboardCaptureOption
  ): Promise<unknown> {
    return this.executor.enqueuePageAction(
      worktreeId,
      browserPageId,
      async (_sessionName, target) => {
        const wc = this.executor.getWebContents(target.webContentsId)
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
        let clipboard: ReturnType<typeof beginActiveViewerClipboardCapture>
        const clip = cdpButton === 'left' ? captureClipboard : undefined
        let succeeded = false
        try {
          armViewerClipboardCapture(wc, clip)
          await waitForPagePaint(this.executor.browserManager, wc, target.webContentsId)
          await this.executor.browserManager.control.showAgentPointer(wc, {
            type: 'mouseMoved',
            x,
            y
          })
          // Only a phone's tap (it sends a radius) can focus its target while hit testing.
          if (radius !== undefined) {
            releaseFocusGuard = await focusPageForPress(
              this.executor.browserManager,
              wc,
              target.webContentsId
            )
          }
          // The page can't see into a cross-site frame, so its tap retargeting would take the frame's tap.
          const tapsFrame =
            radius !== undefined &&
            (await isCrossSiteFrameUnderPointer(wc, sendGuestCdpCommand.bind(null, wc), { x, y }))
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
            this.executor.browserManager.control.creditPageInput(target.webContentsId)
            forgetBrowserGuestInputGestures(wc)
          }
          if (radius !== undefined) {
            creditClick()
            clipboard = beginActiveViewerClipboardCapture(wc, clip)
          }
          const point =
            cdpButton === 'left' && !tapsFrame
              ? // DOM activation drops modifiers; let CDP dispatch modifier clicks.
                await resolveMobileTouchClickPoint(wc.debugger, x, y, radius, cdpModifiers === 0)
              : { x, y, adjusted: false, handled: false }
          const pressPointer = { type: 'mousePressed', x: point.x, y: point.y }
          if (point.handled) {
            // Mobile-emulated guests can ignore CDP clicks, so hit testing already activated the control.
            await this.executor.browserManager.control.showAgentPointer(wc, pressPointer)
          } else {
            // Keep preparatory mouseMoved outside clipboard capture so hover handlers cannot hijack clicks.
            clipboard = (clipboard?.close({ grantAsyncCredit: false }), undefined)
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
            const press = {
              type: 'mousePressed',
              x: point.x,
              y: point.y,
              button: cdpButton,
              buttons: heldButtons | buttons,
              modifiers: cdpModifiers,
              clickCount: 1
            }
            clipboard = await commitGuestMouseEvent(wc, press, async (deliver) => {
              // Guard at the press, a tap's too: a slow page answers the move and the routing late, and
              // a guard taken before them misses a composition the user starts meanwhile (#60396).
              const releaseEarlierGuard = releaseFocusGuard
              const releasePressGuard = await focusPageForPress(
                this.executor.browserManager,
                wc,
                target.webContentsId
              )
              releaseFocusGuard = () => {
                releasePressGuard()
                releaseEarlierGuard()
              }
              let pressClipboard: typeof clipboard
              try {
                assertRemoteCliBrowserAccess(target.webContentsId)
                assertExpectedPageUrlForStep()
                // A refused click must leave the person's earlier input in the page as it was.
                creditClick()
                // Not awaited: its viewport read would reopen the gap between the guard and the press.
                void this.executor.browserManager.control
                  .showAgentPointer(wc, pressPointer)
                  .catch(() => {})
                if (cdpButton === 'right') {
                  noteInjectedRightPress(wc, 'mousePressed')
                } else {
                  pressClipboard = beginActiveViewerClipboardCapture(wc, clip)
                }
                await deliver()
                return pressClipboard
              } catch (error) {
                pressClipboard?.close({ grantAsyncCredit: false })
                releaseFocusGuard()
                throw error
              }
            })
            try {
              const release = { ...press, type: 'mouseReleased', buttons: heldButtons }
              await commitGuestMouseEvent(wc, release, async (deliver) => {
                assertExpectedPageUrlForStep()
                if (cdpButton === 'right') {
                  noteInjectedRightPress(wc, 'mouseReleased')
                }
                await deliver()
              })
            } catch (error) {
              clipboard = (clipboard?.close({ grantAsyncCredit: false }), undefined)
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
          succeeded = true
          return {
            clicked: {
              x: point.x,
              y: point.y,
              button: cdpButton,
              adjusted: point.adjusted,
              handled: point.handled
            },
            ...clipboard?.result()
          }
        } finally {
          clipboard?.close({ grantAsyncCredit: succeeded })
          releaseFocusGuard()
          lease.release()
        }
      },
      { ensureSession: false }
    )
  }
}
