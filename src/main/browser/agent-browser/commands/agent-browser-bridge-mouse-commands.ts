import { parseAgentDevice, applyAgentViewport } from './agent-browser-viewport'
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
import { isCrossSiteFrameUnderPointer } from '../../cdp/input/cross-site-frame-pointer-route'
import { touchEmulationParams as touchParams } from '../../cdp/input/guest-touch-emulation'
import { assertRemoteCliBrowserAccess } from '../../../runtime/desktop-browser-bridge/remote-cli-browser-scope'
import { forgetRemoteCliHeldMousePress } from '../../routing/input-ownership/remote-cli-page-admission'
import { AgentBrowserBridgePointerCommands } from './agent-browser-bridge-pointer-commands'
import { agentBrowserSetMediaArguments } from '../protocol/agent-browser-set-media-arguments'
import { forgetBrowserGuestInputGestures } from '../../guest-lifecycle/input/browser-guest-input-gesture'
import { assertFinitePointerValues, cdpPointerStateFor } from '../../cdp/input/cdp-pointer-input'
import { activeRpcBrowserPagePicker } from '../session-routing/person-pick-hold'
import { assertUploadFilesExist } from '../../cdp/input/browser-upload-files'
import { noteInjectedRightPress } from '../../guest-lifecycle/input/browser-guest-context-menu-target'
import { setBrowserGuestHttpAuthCredentials } from '../../guest-lifecycle/prompts/browser-http-auth-credentials'
import {
  armViewerClipboardCapture,
  beginActiveViewerClipboardCapture,
  type StreamedBrowserClipboardCaptureOption
} from '../../guest-lifecycle/input/browser-streamed-clipboard-rpc'

export abstract class AgentBrowserBridgeMouseCommands extends AgentBrowserBridgePointerCommands {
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
        let clipboard: ReturnType<typeof beginActiveViewerClipboardCapture>
        const clip = cdpButton === 'left' ? captureClipboard : undefined
        let succeeded = false
        try {
          armViewerClipboardCapture(wc, clip)
          await this.waitForPagePaint(wc, target.webContentsId)
          await this.browserManager.showAgentPointer(wc, { type: 'mouseMoved', x, y })
          // Only a phone's tap (it sends a radius) can focus its target while hit testing.
          if (radius !== undefined) {
            releaseFocusGuard = await this.focusPageForPress(wc, target.webContentsId)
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
            this.browserManager.creditPageInput(target.webContentsId)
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
            await this.browserManager.showAgentPointer(wc, pressPointer)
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
            } else {
              clipboard = beginActiveViewerClipboardCapture(wc, clip)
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
    const args =
      text !== undefined ? ['find', locator, value, action, text] : ['find', locator, value, action]
    const run = (sessionName: string): Promise<unknown> => this.execAgentBrowser(sessionName, args)
    // `text` reads the element; every other find action acts on it.
    return action === 'text'
      ? this.enqueueTargetedCommand(worktreeId, browserPageId, run)
      : this.enqueuePageAction(worktreeId, browserPageId, run)
  }

  async setDevice(name: string, worktreeId?: string, browserPageId?: string): Promise<unknown> {
    return this.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName, target) => {
      const run = () => this.execAgentBrowser(sessionName, ['set', 'device', name])
      const session = this.sessions.get(sessionName)
      if (!session) {
        throw this.createPageUnavailableError(sessionName)
      }
      await this.connectDeviceSession(sessionName, session)
      const { result, metrics, identity } = await session.proxy.withDevicePreset(run)
      const wc = this.requireTargetWebContents(target)
      const size = metrics ?? result
      const mobile = !!size && typeof size === 'object' && 'mobile' in size && size.mobile === true
      if (!metrics) {
        await sendGuestCdpCommand(wc, 'Emulation.setTouchEmulationEnabled', touchParams(mobile))
      }
      const device = parseAgentDevice(size, !!metrics)
      if (device) {
        // Held across loads like `viewport`, but the page keeps the device's own user agent.
        const override = { ...device, mobile }
        const options = { hold: true, device: { live: !metrics, identity } }
        await applyAgentViewport(this.browserManager, wc, target, override, options)
      }
      return result
    })
  }

  async setHeaders(
    headersJson: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<unknown> {
    return this.enqueueTargetedCommand(worktreeId, browserPageId, (sessionName) =>
      this.execAgentBrowser(sessionName, ['set', 'headers', headersJson])
    )
  }

  async setCredentials(
    user: string,
    pass: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<unknown> {
    return this.enqueueTargetedCommand(worktreeId, browserPageId, async (_session, target) =>
      setBrowserGuestHttpAuthCredentials(this.requireTargetWebContents(target), user, pass)
    )
  }

  async setMedia(
    colorScheme?: string,
    reducedMotion?: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<unknown> {
    const args = agentBrowserSetMediaArguments(colorScheme, reducedMotion)
    return this.enqueueTargetedCommand(worktreeId, browserPageId, (sessionName) =>
      this.execAgentBrowser(sessionName, args)
    )
  }
}
