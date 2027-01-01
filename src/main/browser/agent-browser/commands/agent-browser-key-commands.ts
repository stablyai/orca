import { BrowserError } from '../../browser-error'
import { sendGuestCdpCommand } from '../../cdp/debugger/guest-cdp-command'
import type { ResolvedBrowserCommandTarget } from '../session-routing/agent-browser-command-target'
import { assertClipboardTextWriteWithinLimitWithYield } from '#shared/clipboard/clipboard-text'
import { acquireElectronDebugger } from '../../cdp/debugger/electron-debugger-lease'
import { assertExpectedPageUrlForStep } from '../../cdp/input/browser-expected-page-url'
import { enablePageFocusEmulation } from '../../cdp/input/agent-input-focus-guard'
import {
  runPreparedViewerClipboardCapture,
  type StreamedBrowserClipboardCaptureOption,
  armViewerClipboardCapture,
  runWithViewerClipboardCapture
} from '../../guest-lifecycle/input/browser-streamed-clipboard-rpc'
import type {
  BrowserKeypressResult,
  BrowserTypeResult
} from '#shared/browser/runtime/runtime-browser-contracts'
import { iterateBrowserTextInsertionChunks } from '#shared/browser/automation/browser-text-insertion-chunks'
import { errorMessage } from '#shared/errors/error-message'
import {
  parseCdpKeyEvent,
  imeFallbackKeyEvent,
  typedInputSteps,
  type CdpKeyEvent,
  type TypedInputStep
} from '../../cdp/input/cdp-keyboard-us-layout'
import {
  dispatchPageKeyEvents,
  routePageTextInsertion
} from '../../cdp/input/guest-direct-key-input'
import type { GuestSessionCdpSender } from '../../cdp/input/guest-frame-input-sessions'
import type { GuestEditCommand } from '../../cdp/input/guest-key-event-plan'
import { clearStreamedBrowserClipboardCredit } from '../../guest-lifecycle/input/browser-streamed-clipboard-capture'
import type { AgentBrowserCommandExecutor } from '../command-queue/agent-browser-command-executor'
import { waitForPagePaint } from './agent-browser-page-input'

const META = 4
const SHIFT = 8

// macOS carries out these shortcuts through the app's menu, which keys sent to a page never reach.
const MAC_EDIT_SHORTCUTS: readonly { key: string; modifiers: number; command: GuestEditCommand }[] =
  [
    { key: 'a', modifiers: META, command: 'selectAll' },
    { key: 'z', modifiers: META, command: 'undo' },
    { key: 'Z', modifiers: META | SHIFT, command: 'redo' }
  ]

function macEditCommands({ key, modifiers }: CdpKeyEvent): GuestEditCommand[] {
  return process.platform === 'darwin'
    ? MAC_EDIT_SHORTCUTS.filter(
        (shortcut) => shortcut.key === key && shortcut.modifiers === modifiers
      ).map(({ command }) => command)
    : []
}

// Bounds the events a typed run holds and how long it keeps the main loop busy.
const MAX_KEY_EVENTS_PER_RUN = 512

export class AgentBrowserKeyCommands {
  constructor(
    private readonly executor: Pick<
      AgentBrowserCommandExecutor,
      | 'browserManager'
      | 'createPageUnavailableError'
      | 'enqueuePageAction'
      | 'ensureSession'
      | 'execAgentBrowser'
      | 'getWebContents'
      | 'requireTargetWebContents'
    >
  ) {}

  async keypress(
    key: string,
    worktreeId?: string,
    browserPageId?: string,
    captureClipboard?: StreamedBrowserClipboardCaptureOption
  ): Promise<BrowserKeypressResult> {
    return this.executor.enqueuePageAction(
      worktreeId,
      browserPageId,
      async (sessionName, target) => {
        const parsed = parseCdpKeyEvent(key) ?? imeFallbackKeyEvent(key)
        if (!parsed) {
          const wc = this.executor.getWebContents(target.webContentsId)
          if (wc && !wc.isDestroyed()) {
            clearStreamedBrowserClipboardCredit(wc.id)
          }
          // Unknown keys need the helper; create its session only on this fallback path.
          await this.executor.ensureSession(sessionName, target.browserPageId, target.webContentsId)
          const runFallback = async (): Promise<BrowserKeypressResult> =>
            await this.executor.execAgentBrowser<BrowserKeypressResult>(sessionName, ['press', key])
          const activeWc = this.executor.getWebContents(target.webContentsId)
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
    return this.executor.enqueuePageAction(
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
    text: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<unknown> {
    await assertClipboardTextWriteWithinLimitWithYield(text)
    return this.executor.enqueuePageAction(
      worktreeId,
      browserPageId,
      async (sessionName, target) => {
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
  async pressKeysInPage(
    sessionName: string,
    target: ResolvedBrowserCommandTarget,
    steps: Iterable<TypedInputStep>,
    captureClipboard?: StreamedBrowserClipboardCaptureOption
  ): Promise<string | undefined> {
    const wc = this.executor.requireTargetWebContents(target)
    clearStreamedBrowserClipboardCredit(wc.id)
    let releaseDebugger = (): void => {}
    try {
      releaseDebugger = acquireElectronDebugger(wc).release
      const armed = armViewerClipboardCapture(wc, captureClipboard)
      await waitForPagePaint(this.executor.browserManager, wc, target.webContentsId)
      // Editors like Monaco ignore keys while the page reports that it has no focus.
      await enablePageFocusEmulation(
        (method, params) => wc.debugger.sendCommand(method, params),
        wc
      )
      // Keys travel apart from frame IPC, so a cold first key waits for the focused frame's bridge.
      if (armed) {
        await armed
      }
      const send: GuestSessionCdpSender = (method, params, sessionId) =>
        sendGuestCdpCommand(wc, method, params, sessionId)
      const guardFocus = (): Promise<() => void> =>
        this.executor.browserManager.control.guardUserFocusForAgentInput(target.webContentsId)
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
                ...(step.text === null ? {} : { text: step.text, unmodifiedText: step.text }),
                commands: macEditCommands(step)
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
      if (!this.executor.getWebContents(target.webContentsId)) {
        throw this.executor.createPageUnavailableError(sessionName)
      }
      throw new BrowserError(
        'browser_error',
        `Failed to send keys to browser page ${target.browserPageId}: ${errorMessage(error)}`
      )
    } finally {
      releaseDebugger()
    }
  }
}
