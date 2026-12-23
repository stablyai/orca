import { redactKagiSessionToken } from '../../../../shared/browser/navigation/browser-url'
import type { BrowserScreenshotOptions } from '../../../../shared/rpc-contract/browser/browser-observation-params'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { app, nativeImage, type WebContents } from 'electron'
import type {
  BrowserCaptureStartResult,
  BrowserCaptureStopResult,
  BrowserScreenshotResult,
  BrowserEvalResult
} from '../../../../shared/browser/runtime/runtime-browser-contracts'
import { BrowserError } from '../../browser-error'
import { SCREENSHOT_TIMEOUT_MS, withTimeout } from '../../cdp/commands/cdp-screenshot'
import { captureFullPageScreenshot } from '../../cdp/commands/cdp-full-page-screenshot'
import {
  agentBrowserScreenshotArgs,
  readAgentBrowserScreenshot
} from '../observation/agent-browser-screenshot-arguments'
import { readRasterImageDimensions } from '../../../../shared/file-preview/raster-image-dimensions'
import { acquireElectronDebugger } from '../../cdp/debugger/electron-debugger-lease'
import { sendGuestCdpCommand } from '../../cdp/debugger/guest-cdp-command'
import { AgentBrowserBridgePageMenuCommands } from './agent-browser-bridge-page-menu-commands'
import { ORCA_TAB_SESSION_PREFIX } from '../session-lifecycle/agent-browser-session-name'
import { captureRemoteCliBrowserWorkBound } from '../../../runtime/desktop-browser-bridge/remote-cli-browser-scope'
import {
  assertBrowserPasswordAgentMayRead,
  captureUnlessBrowserPasswordAgentFilled,
  claimBrowserPasswordAgentScript
} from '../../../browser-passwords/browser-password-agent-page-guard'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../../shared/concurrency/abort-signal-reason'

export abstract class AgentBrowserBridgeCaptureCommands extends AgentBrowserBridgePageMenuCommands {
  async screenshot(
    options: BrowserScreenshotOptions,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<BrowserScreenshotResult> {
    return this.enqueueTargetedCommand(worktreeId, browserPageId, (sessionName, target) =>
      captureUnlessBrowserPasswordAgentFilled(target.webContentsId, '`screenshot`', async () => {
        const wc = this.requireTargetWebContents(target)
        const raw = await this.execAgentBrowser(
          sessionName,
          agentBrowserScreenshotArgs(options, { outputDir: app.getPath('temp') }),
          { cliArgv: true }
        )
        const format = options.format ?? 'png'
        return readAgentBrowserScreenshot(raw, format, (bytes) =>
          encodeInCssPixels(bytes, format, wc)
        )
      })
    )
  }

  async fullPageScreenshot(
    format?: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<BrowserScreenshotResult> {
    return this.enqueueTargetedCommand(worktreeId, browserPageId, (_sessionName, target) =>
      captureUnlessBrowserPasswordAgentFilled(
        target.webContentsId,
        '`full screenshot`',
        async () => {
          const wc = this.requireTargetWebContents(target)
          try {
            return await captureFullPageScreenshot(wc, format === 'jpeg' ? 'jpeg' : 'png', () =>
              this.browserManager.holdPaintForScreenshot(target.webContentsId)
            )
          } catch (error) {
            throw new BrowserError('browser_error', (error as Error).message)
          }
        }
      )
    )
  }

  async evaluate(
    expression: string,
    worktreeId?: string,
    browserPageId?: string,
    signal?: AbortSignal
  ): Promise<BrowserEvalResult> {
    // Capture the host's scope before the queue can run this command elsewhere.
    const bound = captureRemoteCliBrowserWorkBound()
    return this.enqueueTargetedCommand(
      worktreeId,
      browserPageId,
      async (_sessionName, target) => {
        throwIfSignalAborted(signal)
        const wc = this.requireTargetWebContents(target)
        // Same tick as the CDP send: a saved-password fill and agent script never both pass.
        claimBrowserPasswordAgentScript(target.webContentsId, 'eval')
        let releaseDebugger = (): void => {}
        try {
          releaseDebugger = acquireElectronDebugger(wc).release
          // A caller leaving frees the page queue but does not terminate its script.
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Runtime.evaluate with returnByValue always answers this CDP shape; unchanged from before the bound.
          const { result, exceptionDetails } = (await waitForPromiseWithSignal(
            bound(
              sendGuestCdpCommand(wc, 'Runtime.evaluate', {
                expression,
                returnByValue: true,
                awaitPromise: true
              }),
              () => void wc.debugger.sendCommand('Runtime.terminateExecution').catch(() => {})
            ),
            signal
          )) as {
            result: { value?: unknown; description?: string }
            exceptionDetails?: { text: string; exception?: { description?: string } }
          }
          if (exceptionDetails) {
            throw new BrowserError(
              'browser_eval_error',
              exceptionDetails.exception?.description ?? exceptionDetails.text
            )
          }

          const currentTarget = this.resolveCommandTarget(worktreeId, target.browserPageId)
          if (currentTarget.webContentsId !== target.webContentsId) {
            throw new BrowserError(
              'browser_tab_changed',
              `Browser page ${target.browserPageId} changed while evaluating; retry the command`
            )
          }
          return {
            result:
              result.value !== undefined
                ? typeof result.value === 'object' && result.value !== null
                  ? JSON.stringify(result.value)
                  : String(result.value)
                : (result.description ?? ''),
            origin: redactKagiSessionToken(wc.getURL())
          }
        } catch (error) {
          if (error instanceof BrowserError) {
            throw error
          }
          if (!this.getWebContents(target.webContentsId)) {
            throw this.createPageUnavailableError(
              `${ORCA_TAB_SESSION_PREFIX}${target.browserPageId}`
            )
          }
          throw new BrowserError(
            'browser_error',
            `Failed to evaluate in browser page ${target.browserPageId}: ${error instanceof Error ? error.message : String(error)}`
          )
        } finally {
          releaseDebugger()
        }
      },
      { ensureSession: false }
    )
  }

  async captureStart(
    worktreeId?: string,
    browserPageId?: string
  ): Promise<BrowserCaptureStartResult> {
    return this.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName, target) => {
      // A HAR records request bodies, so it would keep the sign-in request's password.
      assertBrowserPasswordAgentMayRead(target.webContentsId, '`capture start`')
      const result = (await this.execAgentBrowser(sessionName, [
        'network',
        'har',
        'start'
      ])) as BrowserCaptureStartResult
      const session = this.sessions.get(sessionName)
      if (session) {
        session.activeCapture = true
      }
      return result
    })
  }

  async captureStop(
    worktreeId?: string,
    browserPageId?: string
  ): Promise<BrowserCaptureStopResult> {
    return this.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) => {
      const result = (await this.execAgentBrowser(sessionName, [
        'network',
        'har',
        'stop'
      ])) as BrowserCaptureStopResult
      const session = this.sessions.get(sessionName)
      if (session) {
        session.activeCapture = false
      }
      return result
    })
  }
}

const CssViewportMetrics = lazyZodSchema(() =>
  z.object({
    cssVisualViewport: z.object({ clientWidth: z.number(), clientHeight: z.number() })
  })
)

// Captures come back in device pixels (HiDPI, zoom, emulated DPR); CSS pixels keep x/y equal to page coordinates.
async function encodeInCssPixels(
  bytes: Buffer,
  format: 'png' | 'jpeg',
  wc: WebContents
): Promise<string> {
  let release = (): void => {}
  let metrics: unknown
  try {
    release = acquireElectronDebugger(wc).release
    metrics = await withTimeout(
      sendGuestCdpCommand(wc, 'Page.getLayoutMetrics', {}),
      SCREENSHOT_TIMEOUT_MS,
      'Screenshot timed out — the browser page did not respond.'
    )
  } catch (error) {
    if (error instanceof BrowserError) {
      throw error
    }
    throw new BrowserError(
      'browser_error',
      `Screenshot failed: ${error instanceof Error ? error.message : String(error)}`
    )
  } finally {
    release()
  }
  const viewport = CssViewportMetrics.safeParse(metrics)
  const size = readRasterImageDimensions(bytes)
  if (!viewport.success || !size || size.width === 0 || size.height === 0) {
    return bytes.toString('base64')
  }
  // The viewport sizes leave out scrollbars the image includes; the axis without one gives the true ratio.
  const { clientWidth, clientHeight } = viewport.data.cssVisualViewport
  const scale = Math.max(clientWidth / size.width, clientHeight / size.height)
  const cssWidth = Math.round(size.width * scale)
  if (!(scale > 0) || cssWidth === size.width) {
    return bytes.toString('base64')
  }
  const resized = nativeImage.createFromBuffer(bytes).resize({ width: cssWidth, quality: 'best' })
  return (format === 'jpeg' ? resized.toJPEG(90) : resized.toPNG()).toString('base64')
}
