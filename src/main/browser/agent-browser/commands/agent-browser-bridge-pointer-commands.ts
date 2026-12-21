import { BrowserWindow } from 'electron'
import { restoreFailedPointerInput } from './agent-browser-pointer-recovery'
import type { ResolvedBrowserCommandTarget } from '../session-routing/agent-browser-command-target'
import { BrowserError } from '../../browser-error'
import {
  cdpMouseModifierMask,
  normalizeCdpPointerButton,
  type BrowserMouseModifier
} from '../../cdp/input/cdp-pointer-targets'
import {
  assertFinitePointerValues,
  cdpPointerStateFor,
  pressCdpPointerButton,
  releaseCdpPointerButton,
  resolveCdpPointerReleaseButton as releaseButton,
  type CdpPointerState
} from '../../cdp/input/cdp-pointer-input'
import { acquireElectronDebugger } from '../../cdp/debugger/electron-debugger-lease'
import { assertExpectedPageUrlForStep } from '../../cdp/input/browser-expected-page-url'
import { sendGuestCdpCommand } from '../../cdp/debugger/guest-cdp-command'
import { prepareGuestCdpInput } from '../../cdp/debugger/guest-cdp-input-scale'
import { AgentBrowserBridgeInputCommands } from './agent-browser-bridge-input-commands'
import { isEmbeddedGuest } from '../../cdp/input/guest-direct-key-input'
import { enablePageFocusEmulation } from '../../cdp/input/agent-input-focus-guard'
import { waitForGuestFirstPaint } from '../../cdp/debugger/guest-first-paint'
import { noteInjectedRightPress } from '../../guest-lifecycle/input/browser-guest-context-menu-target'
import { activeRpcBrowserPagePicker } from '../session-routing/person-pick-hold'
import {
  prepareViewerPointerClipboard,
  runPreparedViewerClipboardCapture,
  type StreamedBrowserClipboardCaptureOption
} from '../../guest-lifecycle/input/browser-streamed-clipboard-rpc'

type CdpPointerEventParams = {
  type: 'mouseMoved' | 'mousePressed' | 'mouseReleased' | 'mouseWheel'
  x: number
  y: number
  button?: string
  buttons?: number
  clickCount?: number
  modifiers?: number
  deltaX?: number
  deltaY?: number
}

/** Coordinate input needs no snapshot and can bypass the helper. */
export abstract class AgentBrowserBridgePointerCommands extends AgentBrowserBridgeInputCommands {
  private async dispatchPointerEvent<T extends object>(
    sessionName: string,
    target: ResolvedBrowserCommandTarget,
    describe: string,
    build: (state: CdpPointerState) => {
      params: CdpPointerEventParams
      preMoveParams?: CdpPointerEventParams
      captureClipboard?: StreamedBrowserClipboardCaptureOption
      result: T
    }
  ): Promise<T> {
    const wc = this.getWebContents(target.webContentsId)
    if (!wc || wc.isDestroyed()) {
      throw new BrowserError(
        'browser_tab_not_found',
        `Browser page ${target.browserPageId} is no longer available`
      )
    }
    const state = cdpPointerStateFor(wc, activeRpcBrowserPagePicker())
    // Restore tracked state if dispatch fails, or later events report phantom held buttons.
    const preDispatch = { ...state }
    let release: CdpPointerEventParams | undefined
    let moved = false
    let releaseDebugger = (): void => {}
    let releaseFocusGuard = (): void => {}
    try {
      releaseDebugger = acquireElectronDebugger(wc).release
      const { params, preMoveParams, captureClipboard, result } = build(state)
      const press = params.type === 'mousePressed'
      release = params.type === 'mouseReleased' ? params : undefined
      const clip = params.button === 'left' ? captureClipboard : undefined
      const isPerson = this.browserManager.isPersonCommandRunning(wc.id)
      prepareViewerPointerClipboard(wc, params.type, isPerson, clip)
      await this.waitForPagePaint(wc, target.webContentsId)
      if (preMoveParams) {
        await this.browserManager.showAgentPointer(wc, preMoveParams)
        assertExpectedPageUrlForStep()
        if (params.type === 'mouseWheel') {
          prepareGuestCdpInput(wc, 'Input.dispatchMouseEvent', params)
        }
        await sendGuestCdpCommand(wc, 'Input.dispatchMouseEvent', preMoveParams)
        Object.assign(preDispatch, { x: preMoveParams.x, y: preMoveParams.y })
        moved = true
      }
      await this.browserManager.showAgentPointer(wc, params)
      if (press) {
        releaseFocusGuard = await this.focusPageForPress(wc, target.webContentsId)
      }
      assertExpectedPageUrlForStep()
      if (params.button === 'right' && (press || params.type === 'mouseReleased')) {
        noteInjectedRightPress(wc, press ? 'mousePressed' : 'mouseReleased')
      }
      return await runPreparedViewerClipboardCapture(wc, clip, async () => {
        await sendGuestCdpCommand(wc, 'Input.dispatchMouseEvent', params)
        return result
      })
    } catch (error) {
      await restoreFailedPointerInput(wc, state, preDispatch, release, error)
      // Browser error codes let the pane recognize and reclaim a dead page.
      if (error instanceof BrowserError) {
        error.message += moved ? ` Pointer moved to (${preDispatch.x}, ${preDispatch.y}).` : ''
        throw error
      }
      if (!this.getWebContents(target.webContentsId)) {
        throw this.createPageUnavailableError(sessionName)
      }
      throw new BrowserError(
        'browser_error',
        `Failed to ${describe} in browser page ${target.browserPageId}: ${error instanceof Error ? error.message : String(error)}`
      )
    } finally {
      releaseFocusGuard()
      releaseDebugger()
    }
  }

  // Bridge input skips the CDP proxy's queue, so it waits for the first paint itself.
  protected async waitForPagePaint(wc: Electron.WebContents, webContentsId: number): Promise<void> {
    await waitForGuestFirstPaint(
      wc,
      (method, params, sessionId) => sendGuestCdpCommand(wc, method, params, sessionId),
      () => this.browserManager.holdPaintForCapture(webContentsId)
    )
  }

  // Emulation keeps the page focused for the agent without taking the user's keyboard.
  protected async focusPageForPress(
    wc: Electron.WebContents,
    webContentsId: number
  ): Promise<() => void> {
    await enablePageFocusEmulation((method, params) => wc.debugger.sendCommand(method, params), wc)
    if (!isEmbeddedGuest(wc)) {
      // Native focus activates and raises a popup or serve window, so only use it inside a focused one.
      // fromWebContents also returns the BaseWindow that hosts a popup's view.
      if (BrowserWindow.fromWebContents(wc)?.isFocused()) {
        wc.focus()
      }
      return () => {}
    }
    return await this.browserManager.guardUserFocusForAgentInput(webContentsId)
  }

  async mouseMove(
    x: number,
    y: number,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<unknown> {
    return this.enqueueInertAction(
      worktreeId,
      browserPageId,
      async (sessionName, target) =>
        this.dispatchPointerEvent(sessionName, target, 'move the pointer', (state) => {
          assertFinitePointerValues({ x, y })
          state.x = x
          state.y = y
          return {
            params: {
              type: 'mouseMoved',
              x,
              y,
              button: state.button,
              buttons: state.buttons
            },
            result: { moved: true }
          }
        }),
      { ensureSession: false }
    )
  }

  private preparePositionedPreMove(
    state: CdpPointerState,
    x?: number,
    y?: number
  ): { positioned: boolean; preMoveParams?: CdpPointerEventParams } {
    if ((x === undefined) !== (y === undefined)) {
      throw new BrowserError('invalid_argument', 'Pointer input requires both x and y.')
    }
    if (x === undefined || y === undefined || (state.x === x && state.y === y)) {
      return { positioned: x !== undefined }
    }
    assertFinitePointerValues({ x, y })
    const preMoveParams: CdpPointerEventParams = {
      type: 'mouseMoved',
      x,
      y,
      button: state.button,
      buttons: state.buttons
    }
    state.x = x
    state.y = y
    return { positioned: true, preMoveParams }
  }

  async mouseDown(
    button?: string,
    worktreeId?: string,
    browserPageId?: string,
    modifiers?: BrowserMouseModifier[],
    x?: number,
    y?: number,
    captureClipboard?: StreamedBrowserClipboardCaptureOption
  ): Promise<unknown> {
    return this.enqueuePageAction(
      worktreeId,
      browserPageId,
      async (sessionName, target) =>
        this.dispatchPointerEvent(sessionName, target, 'press the pointer', (state) => {
          const { positioned, preMoveParams } = this.preparePositionedPreMove(state, x, y)
          const cdpButton = normalizeCdpPointerButton(button)
          pressCdpPointerButton(state, cdpButton)
          return {
            captureClipboard,
            preMoveParams,
            params: {
              type: 'mousePressed',
              x: state.x,
              y: state.y,
              button: cdpButton,
              buttons: state.buttons,
              clickCount: state.clickCount,
              modifiers: cdpMouseModifierMask(modifiers)
            },
            result: { pressed: true, ...(positioned ? { positioned: true } : {}) }
          }
        }),
      { ensureSession: false }
    )
  }

  async mouseUp(
    button?: string,
    worktreeId?: string,
    browserPageId?: string,
    modifiers?: BrowserMouseModifier[],
    x?: number,
    y?: number,
    captureClipboard?: StreamedBrowserClipboardCaptureOption
  ): Promise<unknown> {
    return this.enqueuePageAction(
      worktreeId,
      browserPageId,
      async (sessionName, target) =>
        this.dispatchPointerEvent(sessionName, target, 'release the pointer', (state) => {
          const { positioned, preMoveParams } = this.preparePositionedPreMove(state, x, y)
          const cancelled = state.x < 0 && state.y < 0
          const cdpButton = normalizeCdpPointerButton(button ?? releaseButton(state))
          releaseCdpPointerButton(state, cdpButton)
          return {
            captureClipboard,
            preMoveParams: cancelled ? undefined : preMoveParams,
            params: {
              type: 'mouseReleased',
              x: state.x,
              y: state.y,
              button: cdpButton,
              buttons: state.buttons,
              clickCount: state.clickCount,
              modifiers: cdpMouseModifierMask(modifiers)
            },
            result: {
              released: true,
              ...(cancelled ? { cancelled: true } : positioned ? { positioned: true } : {})
            }
          }
        }),
      { ensureSession: false }
    )
  }

  async mouseWheel(
    dy: number,
    dx?: number,
    worktreeId?: string,
    browserPageId?: string,
    x?: number,
    y?: number
  ): Promise<unknown> {
    return this.enqueueInertAction(
      worktreeId,
      browserPageId,
      async (sessionName, target) =>
        this.dispatchPointerEvent(sessionName, target, 'scroll', (state) => {
          assertFinitePointerValues({ dy, dx: dx ?? 0 })
          const { positioned, preMoveParams } = this.preparePositionedPreMove(state, x, y)
          const deltaX = dx ?? 0
          return {
            preMoveParams,
            // Wheel events must target the scrollable under the tracked cursor.
            params: {
              type: 'mouseWheel',
              x: state.x,
              y: state.y,
              deltaX,
              deltaY: dy,
              buttons: state.buttons
            },
            result: {
              scrolled: true,
              deltaX,
              deltaY: dy,
              ...(positioned ? { positioned: true } : {})
            }
          }
        }),
      { ensureSession: false }
    )
  }
}
