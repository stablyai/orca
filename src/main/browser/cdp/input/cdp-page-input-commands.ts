import type { WebSocket } from 'ws'
import type { WebContents } from 'electron'
import type { CdpClientResponseWriter } from '../transport/cdp-client-response-writer'
import type { CdpDebuggerChannel } from '../debugger/cdp-debugger-channel'
import { commitGuestMouseEvent } from '../debugger/guest-cdp-command'
import type { CdpDomFocusReplay } from './cdp-dom-focus-replay'
import {
  enablePageFocusEmulation,
  isFocusRoutedCdpInput,
  isFocusTakingCdpInput,
  type AgentInputFocusGuard
} from './agent-input-focus-guard'
import {
  consumeGuestFullscreenEscape,
  dispatchPageKeyEvent,
  isEmbeddedGuest,
  pageInputRouteUnavailableError,
  routePageTextInsertion
} from './guest-direct-key-input'
import type { GuestSessionCdpSender } from './guest-frame-input-sessions'
import { withAgentInputInjection } from './agent-input-injection'
import { cdpPointerStateFor, moveCdpPointer } from './cdp-pointer-input'
import type { AgentPointerInput } from '../../guest-lifecycle/page-activity/browser-agent-activity'
import type { CapturePaintHold } from '../debugger/guest-paint-hold'
import { waitForGuestFirstPaint } from '../debugger/guest-first-paint'
import { errorMessage } from '#shared/errors/error-message'

/** Shows the agent's pointer at an input's point and resolves once it has landed. */
export type ShowAgentPointer = (input: AgentPointerInput) => Promise<void>

/** Protect user focus while routing CDP input. */
export class CdpPageInputCommands {
  private inputQueue: Promise<void> = Promise.resolve()

  constructor(
    private readonly webContents: WebContents,
    private readonly responder: CdpClientResponseWriter,
    private readonly debuggerChannel: CdpDebuggerChannel,
    private readonly domFocusReplay: CdpDomFocusReplay,
    private readonly guardFocus: AgentInputFocusGuard,
    private readonly showAgentPointer: ShowAgentPointer,
    private readonly holdPaint: CapturePaintHold
  ) {}

  /** Points the agent cursor at a DOM node the agent is about to act on without pointer input. */
  async pointAtNode(backendNodeId: unknown): Promise<void> {
    if (typeof backendNodeId !== 'number') {
      return
    }
    try {
      const box = await this.debuggerChannel.sendDebuggerCommand('DOM.getBoxModel', {
        backendNodeId
      })
      const model = box !== null && typeof box === 'object' && 'model' in box ? box.model : null
      const quad =
        model !== null && typeof model === 'object' && 'content' in model ? model.content : null
      if (!Array.isArray(quad) || quad.length !== 8 || !quad.every(Number.isFinite)) {
        return
      }
      await this.showAgentPointer({
        type: 'mouseMoved',
        x: (quad[0] + quad[2] + quad[4] + quad[6]) / 4,
        y: (quad[1] + quad[3] + quad[5] + quad[7]) / 4
      })
    } catch {
      // A node without a box (hidden, detached) just gets no cursor.
    }
  }

  /** False tells the caller to forward commands for a destroyed page. */
  handle(
    client: WebSocket,
    clientId: number,
    method: string,
    params: Record<string, unknown>,
    sessionId: string | undefined
  ): boolean {
    if (this.webContents.isDestroyed()) {
      return false
    }
    if (method === 'Input.insertText') {
      const pendingFocus = this.domFocusReplay.takePendingFocus(sessionId)
      void this.queueInput(client, () =>
        this.domFocusReplay.insertText(client, clientId, params, sessionId, pendingFocus, () =>
          sessionId
            ? Promise.resolve({
                deliver: (insertParams: Record<string, unknown>) =>
                  this.debuggerChannel.sendDebuggerCommand(
                    'Input.insertText',
                    insertParams,
                    sessionId
                  )
              })
            : routePageTextInsertion(this.webContents, this.sendRoot)
        )
      )
      return true
    }
    // Replaced clients must not deliver queued input to the page.
    this.reply(
      client,
      clientId,
      this.queueInput(client, async () => {
        if (!this.responder.isActiveClient(client)) {
          return {}
        }
        const result = await this.dispatch(method, params, sessionId)
        if (method === 'Input.dispatchMouseEvent' && !sessionId) {
          moveCdpPointer(cdpPointerStateFor(this.webContents, 'agent'), params)
        }
        return result
      })
    )
    return true
  }

  private async dispatch(
    method: string,
    params: Record<string, unknown>,
    sessionId: string | undefined
  ): Promise<unknown> {
    // Frame sessions use frame-local points, so only root-session pointers are shown.
    if (method === 'Input.dispatchMouseEvent' && !sessionId) {
      await this.showAgentPointer(params)
    }
    if (method === 'Input.dispatchKeyEvent' && !sessionId) {
      return await dispatchPageKeyEvent(this.webContents, params, this.sendRoot, this.guardFocus)
    }
    if (
      method === 'Input.dispatchKeyEvent' &&
      consumeGuestFullscreenEscape(this.webContents, params)
    ) {
      return {}
    }
    if (!isEmbeddedGuest(this.webContents)) {
      // Popup and serve pages never borrow native focus, so emulate it as the bridge does.
      if (isFocusTakingCdpInput(method, params)) {
        await enablePageFocusEmulation(this.sendRoot)
      }
      return await this.debuggerChannel.sendDebuggerCommand(method, params, sessionId)
    }
    const send = (): Promise<unknown> =>
      withAgentInputInjection(
        this.webContents,
        () => this.debuggerChannel.sendDebuggerCommand(method, params, sessionId),
        { keyboard: method === 'Input.dispatchKeyEvent' }
      )
    if (!sessionId && isFocusRoutedCdpInput(method)) {
      throw pageInputRouteUnavailableError()
    }
    if (!isFocusTakingCdpInput(method, params)) {
      return await send()
    }
    // Emulate page focus while the pane guards and restores user focus.
    await enablePageFocusEmulation(this.sendRoot)
    const sendGuarded = async (deliver: () => Promise<unknown>): Promise<unknown> => {
      const release = await this.guardFocus()
      try {
        return await deliver()
      } finally {
        release()
      }
    }
    return method === 'Input.dispatchMouseEvent' && !sessionId
      ? await commitGuestMouseEvent(this.webContents, params, sendGuarded)
      : await sendGuarded(send)
  }

  private reply(client: WebSocket, clientId: number, result: Promise<unknown>): void {
    result.then(
      (value) => this.responder.sendResult(clientId, value, client),
      (err: unknown) => this.responder.sendError(clientId, errorMessage(err), client)
    )
  }

  private readonly sendRoot: GuestSessionCdpSender = (method, params, sessionId) =>
    this.debuggerChannel.sendDebuggerCommand(method, params, sessionId)

  // Focus awaits must not reorder pipelined key, text, or pointer events.
  private queueInput<T>(client: WebSocket, run: () => Promise<T>): Promise<T> {
    // A replaced client's input is dropped, so it skips the paint wait.
    const result = this.inputQueue.then(async () => {
      if (this.responder.isActiveClient(client)) {
        await waitForGuestFirstPaint(this.webContents, this.sendRoot, this.holdPaint)
      }
      return await run()
    })
    this.inputQueue = result.then(
      () => undefined,
      () => undefined
    )
    return result
  }
}
