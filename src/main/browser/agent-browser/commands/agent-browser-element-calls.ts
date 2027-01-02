import { BrowserError } from '../../browser-error'
import { sendGuestCdpCommand } from '../../cdp/debugger/guest-cdp-command'
import { assertExpectedPageUrlForStep } from '../../cdp/input/browser-expected-page-url'
import type { WebContents } from 'electron'
import type { CapturedElement } from '../../cdp/commands/cdp-element-capture'
import {
  emulateFrameFocus,
  readRecord,
  readString,
  type GuestSessionCdpSender
} from '../../cdp/input/guest-frame-input-sessions'
import type { AgentBrowserCommandExecutor } from '../command-queue/agent-browser-command-executor'
import { errorMessage } from '#shared/errors/error-message'
import { focusPageForPress } from './agent-browser-page-input'

export type CapturedTarget = { wc: WebContents; captured: CapturedElement }

type ElementFunctionOptions = {
  args?: unknown[]
  userGesture?: boolean
  /** The function focuses its element, which must wait out the user's IME composition. */
  movesFocus?: boolean
  awaitPromise?: boolean
}

export class AgentBrowserElementCalls {
  constructor(
    private readonly executor: Pick<
      AgentBrowserCommandExecutor,
      | 'browserManager'
      | 'createPageUnavailableError'
      | 'execAgentBrowser'
      | 'getWebContents'
      | 'sessions'
    >
  ) {}

  /** Runs a browser-element-functions action on the element the helper resolves, in its own frame. */
  async actOnElement(
    sessionName: string,
    element: string,
    action: string,
    functionDeclaration: string,
    options: ElementFunctionOptions = {}
  ): Promise<unknown> {
    const target = await this.captureElement(sessionName, element)
    return await this.callElementFunction(
      sessionName,
      target,
      element,
      action,
      functionDeclaration,
      options
    )
  }

  /** Resolves a ref or selector to the element the helper found, with the CDP session of its frame. */
  async captureElement(
    sessionName: string,
    element: string,
    { pointAtTarget = true }: { pointAtTarget?: boolean } = {}
  ): Promise<CapturedTarget> {
    const session = this.executor.sessions.get(sessionName)
    if (!session) {
      throw this.executor.createPageUnavailableError(sessionName)
    }
    session.proxy.elementCapture.start()
    if (pointAtTarget) {
      session.proxy.pointAtNextNode(true)
    }
    let captured: CapturedElement | null
    try {
      // Any element read makes the helper resolve the ref or selector, in whichever frame owns it.
      await this.executor.execAgentBrowser(sessionName, ['get', 'attr', element, 'id'])
    } finally {
      if (pointAtTarget) {
        session.proxy.pointAtNextNode(false)
      }
      captured = session.proxy.elementCapture.stop()
    }
    const wc = this.executor.getWebContents(session.webContentsId)
    if (!wc) {
      throw this.executor.createPageUnavailableError(sessionName)
    }
    if (!captured) {
      throw new BrowserError('browser_error', `Could not resolve ${element} in the page`)
    }
    return { wc, captured }
  }

  async callElementFunction(
    sessionName: string,
    { wc, captured }: CapturedTarget,
    element: string,
    action: string,
    functionDeclaration: string,
    {
      args = [],
      userGesture = false,
      movesFocus = false,
      awaitPromise = false
    }: ElementFunctionOptions = {}
  ): Promise<unknown> {
    if (movesFocus && captured.sessionId) {
      const send: GuestSessionCdpSender = (method, params, sessionId) =>
        wc.debugger.sendCommand(method, params, sessionId)
      await emulateFrameFocus(wc, send, captured.sessionId)
    }
    // A guest focus move discards the window's macOS IME composition (Chromium 150), as a press does.
    // Like a press it also needs the page to count as focused, or the page gets no focus events.
    const release = movesFocus
      ? await focusPageForPress(this.executor.browserManager, wc, wc.id)
      : null
    let response: unknown
    try {
      response = await this.sendElementCdpCommand(
        sessionName,
        wc,
        'Runtime.callFunctionOn',
        {
          objectId: captured.objectId,
          functionDeclaration,
          arguments: args.map((value) => ({ value })),
          returnByValue: true,
          ...(userGesture ? { userGesture } : {}),
          ...(awaitPromise ? { awaitPromise } : {})
        },
        captured.sessionId
      )
    } finally {
      release?.()
    }
    const exception = readRecord(response, 'exceptionDetails')
    if (exception) {
      const description = readString(readRecord(exception, 'exception'), 'description')
      throw new BrowserError(
        'browser_eval_error',
        description ?? readString(exception, 'text') ?? 'Page function failed'
      )
    }
    const outcome = readRecord(response, 'result')?.value
    if (typeof outcome === 'string') {
      throw new BrowserError(
        'browser_element_not_interactable',
        `Cannot ${action} ${element}: ${outcome}`
      )
    }
    return outcome
  }

  sendElementCdpCommand(
    sessionName: string,
    wc: WebContents,
    method: string,
    params: Record<string, unknown>,
    sessionId: string | undefined
  ): Promise<unknown> {
    assertExpectedPageUrlForStep()
    return sendGuestCdpCommand(wc, method, params, sessionId).catch((error: unknown) => {
      if (error instanceof BrowserError) {
        throw error
      }
      const session = this.executor.sessions.get(sessionName)
      if (!session || !this.executor.getWebContents(session.webContentsId)) {
        throw this.executor.createPageUnavailableError(sessionName)
      }
      throw new BrowserError('browser_cdp_error', errorMessage(error))
    })
  }
}
