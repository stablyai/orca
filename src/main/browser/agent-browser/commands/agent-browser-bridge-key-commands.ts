import type { BrowserPasteRequest } from '../../../../shared/rpc-contract/browser/browser-params'
import { prepareFocusedFieldPaste } from '../../cdp/input/guest-renderer-text-insertion'
import { withAgentInputInjection } from '../../cdp/input/agent-input-injection'
import type {
  BrowserKeypressResult,
  BrowserTypeResult
} from '../../../../shared/browser/runtime/runtime-browser-contracts'
import { assertClipboardTextWriteWithinLimitWithYield } from '../../../../shared/clipboard/clipboard-text'
import { iterateBrowserTextInsertionChunks } from '../../../../shared/browser/automation/browser-text-insertion-chunks'
import { BrowserError } from '../../browser-error'
import { acquireElectronDebugger } from '../../cdp/debugger/electron-debugger-lease'
import {
  parseCdpKeyEvent,
  imeFallbackKeyEvent,
  typedInputSteps,
  type TypedInputStep
} from '../../cdp/input/cdp-keyboard-us-layout'
import type { ResolvedBrowserCommandTarget } from '../session-routing/agent-browser-command-target'
import {
  dispatchPageKeyEvents,
  routePageTextInsertion
} from '../../cdp/input/guest-direct-key-input'
import type { GuestSessionCdpSender } from '../../cdp/input/guest-frame-input-sessions'
import { assertExpectedPageUrlForStep } from '../../cdp/input/browser-expected-page-url'
import { sendGuestCdpCommand } from '../../cdp/debugger/guest-cdp-command'
import { AgentBrowserBridgeCaptureCommands } from './agent-browser-bridge-capture-commands'
import { clearStreamedBrowserClipboardCredit } from '../../guest-lifecycle/input/browser-streamed-clipboard-capture'
import {
  armViewerClipboardCapture,
  runPreparedViewerClipboardCapture,
  runWithViewerClipboardCapture,
  type StreamedBrowserClipboardCaptureOption
} from '../../guest-lifecycle/input/browser-streamed-clipboard-rpc'

// Bounds the events a typed run holds and how long it keeps the main loop busy.
const MAX_KEY_EVENTS_PER_RUN = 512

export abstract class AgentBrowserBridgeKeyCommands extends AgentBrowserBridgeCaptureCommands {
  async keypress(
    key: string,
    worktreeId?: string,
    browserPageId?: string,
    captureClipboard?: StreamedBrowserClipboardCaptureOption
  ): Promise<BrowserKeypressResult> {
    return this.enqueuePageAction(
      worktreeId,
      browserPageId,
      async (sessionName, target) => {
        const parsed = parseCdpKeyEvent(key) ?? imeFallbackKeyEvent(key)
        if (!parsed) {
          const wc = this.getWebContents(target.webContentsId)
          if (wc && !wc.isDestroyed()) {
            clearStreamedBrowserClipboardCredit(wc.id)
          }
          // Unknown keys need the helper; create its session only on this fallback path.
          await this.ensureSession(sessionName, target.browserPageId, target.webContentsId)
          const runFallback = async (): Promise<BrowserKeypressResult> =>
            (await this.execAgentBrowser(sessionName, ['press', key])) as BrowserKeypressResult
          const activeWc = this.getWebContents(target.webContentsId)
          return activeWc && !activeWc.isDestroyed()
            ? runWithViewerClipboardCapture(activeWc, captureClipboard, runFallback)
            : runFallback()
        }
        const clipboardText = await this.pressKeysInPage(
          sessionName,
          target,
          [parsed],
          captureClipboard
        )
        return clipboardText === undefined ? { pressed: key } : { pressed: key, clipboardText }
      },
      { ensureSession: false, requireScopedTarget: true }
    )
  }

  async type(
    input: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<BrowserTypeResult> {
    await assertClipboardTextWriteWithinLimitWithYield(input)
    return this.enqueuePageAction(
      worktreeId,
      browserPageId,
      async (sessionName, target) => {
        // The helper inserts printable text without key events, which key-driven editors ignore.
        await this.pressKeysInPage(sessionName, target, typedInputSteps(input))
        return { typed: true }
      },
      { ensureSession: false, requireScopedTarget: true }
    )
  }

  async keyboardInsertText(
    input: string | { paste: BrowserPasteRequest },
    worktreeId?: string,
    browserPageId?: string
  ): Promise<unknown> {
    const text =
      typeof input === 'string' ? input : input.paste === 'capture' ? '' : input.paste.text
    await assertClipboardTextWriteWithinLimitWithYield(text)
    return this.enqueuePageAction(
      worktreeId,
      browserPageId,
      async (sessionName, target) => {
        if (typeof input !== 'string') {
          const wc = this.requireTargetWebContents(target)
          const lease = acquireElectronDebugger(wc)
          try {
            const send: GuestSessionCdpSender = (method, params, sessionId) =>
              sendGuestCdpCommand(wc, method, params, sessionId)
            const paste = await prepareFocusedFieldPaste(wc, send)
            return await withAgentInputInjection(
              wc,
              () => paste(input.paste, assertExpectedPageUrlForStep),
              { keyboard: false }
            )
          } finally {
            lease.release()
          }
        }
        // Insert text directly over CDP in-process (chunked for large pastes) instead of spawning an external agent-browser CLI.
        if (text.length > 0) {
          await this.pressKeysInPage(sessionName, target, iterateBrowserTextInsertionChunks(text))
        }
        return { inserted: true }
      },
      { ensureSession: false, requireScopedTarget: true }
    )
  }

  /** Sends each key as keydown and keyup to the page's focused element, as a person typing would. */
  protected async pressKeysInPage(
    sessionName: string,
    target: ResolvedBrowserCommandTarget,
    steps: Iterable<TypedInputStep>,
    captureClipboard?: StreamedBrowserClipboardCaptureOption
  ): Promise<string | undefined> {
    const wc = this.requireTargetWebContents(target)
    clearStreamedBrowserClipboardCredit(wc.id)
    let releaseDebugger = (): void => {}
    try {
      releaseDebugger = acquireElectronDebugger(wc).release
      const armed = armViewerClipboardCapture(wc, captureClipboard)
      await this.waitForPagePaint(wc, target.webContentsId)
      // Keys travel apart from frame IPC, so a cold first key waits for the focused frame's bridge.
      if (armed) {
        await armed
      }
      const send: GuestSessionCdpSender = (method, params, sessionId) =>
        sendGuestCdpCommand(wc, method, params, sessionId)
      const guardFocus = (): Promise<() => void> =>
        this.browserManager.guardUserFocusForAgentInput(target.webContentsId)
      let run: Record<string, unknown>[] = []
      const flush = async (): Promise<void> => {
        if (run.length > 0) {
          await dispatchPageKeyEvents(wc, run, send, guardFocus)
          run = []
        }
      }
      const captureResult = await runPreparedViewerClipboardCapture<{ clipboardText?: string }>(
        wc,
        captureClipboard,
        async () => {
          for (const step of steps) {
            if (typeof step === 'string') {
              // Text no key types (emoji, controls) goes in like a paste, between the keys around it.
              await flush()
              const route = await routePageTextInsertion(wc, send)
              assertExpectedPageUrlForStep()
              await route.deliver({ text: step })
              continue
            }
            const event = {
              windowsVirtualKeyCode: step.keyCode,
              nativeVirtualKeyCode: step.keyCode,
              key: step.key,
              code: step.code,
              modifiers: step.modifiers,
              location: step.location
            }
            run.push(
              {
                // keyDown without text makes Blink synthesize empty input; use rawKeyDown for editing keys.
                type: step.text === null ? 'rawKeyDown' : 'keyDown',
                ...event,
                ...(step.text === null ? {} : { text: step.text, unmodifiedText: step.text })
              },
              // Blink clears a modifier's own bit on keyup.
              { type: 'keyUp', ...event, modifiers: step.modifiers & ~step.selfModifier }
            )
            // Tab and Enter can move focus into another frame; long lines yield to the main loop.
            if (
              step.key === 'Tab' ||
              step.key === 'Enter' ||
              run.length >= MAX_KEY_EVENTS_PER_RUN
            ) {
              await flush()
            }
          }
          await flush()
          return {}
        }
      )
      return captureResult.clipboardText
    } catch (error) {
      // Browser error codes let the pane recognize and reclaim a dead page.
      if (error instanceof BrowserError) {
        throw error
      }
      if (!this.getWebContents(target.webContentsId)) {
        throw this.createPageUnavailableError(sessionName)
      }
      throw new BrowserError(
        'browser_error',
        `Failed to send keys to browser page ${target.browserPageId}: ${error instanceof Error ? error.message : String(error)}`
      )
    } finally {
      releaseDebugger()
    }
  }
}
