import { BrowserError } from '../../browser-error'
import { commitGuestMouseEvent, sendGuestCdpCommand } from '../../cdp/debugger/guest-cdp-command'
import type { ResolvedBrowserCommandTarget } from '../session-routing/agent-browser-command-target'
import { restoreFailedPointerInput } from './agent-browser-pointer-recovery'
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
import { assertRemoteCliBrowserAccess } from '../../../runtime/desktop-browser-bridge/remote-cli-browser-scope'
import { acquireElectronDebugger } from '../../cdp/debugger/electron-debugger-lease'
import { assertExpectedPageUrlForStep } from '../../cdp/input/browser-expected-page-url'
import { prepareGuestCdpInput } from '../../cdp/debugger/guest-cdp-input-scale'
import { noteInjectedRightPress } from '../../guest-lifecycle/input/browser-guest-context-menu-target'
import { activeRpcBrowserPagePicker } from '../session-routing/person-pick-hold'
import {
  prepareViewerPointerClipboard,
  runPreparedViewerClipboardCapture,
  type StreamedBrowserClipboardCaptureOption
} from '../../guest-lifecycle/input/browser-streamed-clipboard-rpc'
import type { AgentBrowserCommandExecutor } from '../command-queue/agent-browser-command-executor'
import { waitForPagePaint, focusPageForPress } from './agent-browser-page-input'
import { errorMessage } from '#shared/errors/error-message'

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
export class AgentBrowserPointerCommands {
  constructor(
    private readonly executor: Pick<
      AgentBrowserCommandExecutor,
      | 'browserManager'
      | 'createPageUnavailableError'
      | 'enqueueInertAction'
      | 'enqueuePageAction'
      | 'getWebContents'
    >
  ) {}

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
    const wc = this.executor.getWebContents(target.webContentsId)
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
    try {
      releaseDebugger = acquireElectronDebugger(wc).release
      const { params, preMoveParams, captureClipboard, result } = build(state)
      const press = params.type === 'mousePressed'
      release = params.type === 'mouseReleased' ? params : undefined
      const clip = params.button === 'left' ? captureClipboard : undefined
      const isPerson = this.executor.browserManager.control.isPersonCommandRunning(wc.id)
      prepareViewerPointerClipboard(wc, params.type, isPerson, clip)
      await waitForPagePaint(this.executor.browserManager, wc, target.webContentsId)
      if (preMoveParams) {
        if (params.modifiers) {
          preMoveParams.modifiers = params.modifiers
        }
        await this.executor.browserManager.control.showAgentPointer(wc, preMoveParams)
        assertExpectedPageUrlForStep()
        if (params.type === 'mouseWheel') {
          prepareGuestCdpInput(wc, 'Input.dispatchMouseEvent', params)
        }
        await sendGuestCdpCommand(wc, 'Input.dispatchMouseEvent', preMoveParams)
        Object.assign(preDispatch, { x: preMoveParams.x, y: preMoveParams.y })
        moved = true
      }
      await this.executor.browserManager.control.showAgentPointer(wc, params)
      return await commitGuestMouseEvent(wc, params, async (deliver) => {
        const releaseFocusGuard = press
          ? await focusPageForPress(this.executor.browserManager, wc, target.webContentsId)
          : undefined
        try {
          assertRemoteCliBrowserAccess(target.webContentsId)
          assertExpectedPageUrlForStep()
          if (params.button === 'right' && (press || params.type === 'mouseReleased')) {
            noteInjectedRightPress(wc, press ? 'mousePressed' : 'mouseReleased')
          }
          return await runPreparedViewerClipboardCapture(wc, clip, async () => {
            await deliver()
            return result
          })
        } finally {
          releaseFocusGuard?.()
        }
      })
    } catch (error) {
      await restoreFailedPointerInput(wc, state, preDispatch, release, error)
      // Browser error codes let the pane recognize and reclaim a dead page.
      if (error instanceof BrowserError) {
        error.message += moved ? ` Pointer moved to (${preDispatch.x}, ${preDispatch.y}).` : ''
        throw error
      }
      if (!this.executor.getWebContents(target.webContentsId)) {
        throw this.executor.createPageUnavailableError(sessionName)
      }
      throw new BrowserError(
        'browser_error',
        `Failed to ${describe} in browser page ${target.browserPageId}: ${errorMessage(error)}`
      )
    } finally {
      releaseDebugger()
    }
  }

  async mouseMove(
    x: number,
    y: number,
    worktreeId?: string,
    browserPageId?: string,
    reportEffects = true
  ): Promise<unknown> {
    return this.executor.enqueueInertAction(
      worktreeId,
      browserPageId,
      async (sessionName, target) =>
        this.dispatchPointerEvent(sessionName, target, 'move the pointer', (state) => {
          assertFinitePointerValues({ x, y })
          state.x = x
          state.y = y
          return {
            params: { type: 'mouseMoved', x, y, button: state.button, buttons: state.buttons },
            result: { moved: true }
          }
        }),
      { ensureSession: false, reportEffects }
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
    return this.executor.enqueuePageAction(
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
    return this.executor.enqueuePageAction(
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
    y?: number,
    reportEffects = true
  ): Promise<unknown> {
    return this.executor.enqueueInertAction(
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
      { ensureSession: false, reportEffects }
    )
  }
}
