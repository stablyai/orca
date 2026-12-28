import { BrowserError } from '../../browser-error'
import { sendGuestCdpCommand } from '../../cdp/debugger/guest-cdp-command'
import { redactKagiSessionToken } from '../../../../shared/browser/navigation/browser-url'
import { ORCA_TAB_SESSION_PREFIX } from '../session-lifecycle/agent-browser-session-name'
import { acquireElectronDebugger } from '../../cdp/debugger/electron-debugger-lease'
import { withTimeout, SCREENSHOT_TIMEOUT_MS } from '../../cdp/commands/cdp-screenshot'
import { type WebContents, app, nativeImage } from 'electron'
import type { BrowserScreenshotOptions } from '../../../../shared/rpc-contract/browser/browser-observation-params'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import type {
  BrowserScreenshotResult,
  BrowserEvalResult,
  BrowserPdfResult
} from '../../../../shared/browser/runtime/runtime-browser-contracts'
import type {
  BrowserEvalAtOriginParams,
  BrowserEvalAtOriginResult
} from '#shared/browser/automation/browser-eval-origin'
import { findOriginEvalPage } from '../session-routing/browser-origin-eval-target'
import { captureFullPageScreenshot } from '../../cdp/commands/cdp-full-page-screenshot'
import {
  agentBrowserScreenshotArgs,
  readAgentBrowserScreenshot
} from '../observation/agent-browser-screenshot-arguments'
import { readRasterImageDimensions } from '../../../../shared/file-preview/raster-image-dimensions'
import {
  GuardedBrowserEvaluation,
  type GuardedBrowserEvalParams
} from '../../cdp/commands/cdp-guarded-eval'
import { browserSessionRegistry } from '../../sessions/profiles/browser-session-registry'
import { captureRemoteCliBrowserWorkBound } from '../../../runtime/desktop-browser-bridge/remote-cli-browser-scope'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../../shared/concurrency/abort-signal-reason'
import { errorMessage } from '../../../../shared/errors/error-message'
import { readRemoteCliAdmittedPage } from '../../routing/input-ownership/remote-cli-page-admission'
import type { AgentBrowserCommandExecutor } from '../command-queue/agent-browser-command-executor'

export class AgentBrowserCaptureCommands {
  constructor(
    private readonly executor: Pick<
      AgentBrowserCommandExecutor,
      | 'browserManager'
      | 'createPageUnavailableError'
      | 'enqueueTargetedCommand'
      | 'execAgentBrowser'
      | 'getWebContents'
      | 'livePageUrls'
      | 'registeredTabsWithoutPopups'
      | 'requireTargetWebContents'
      | 'resolveCommandTarget'
    >
  ) {}

  async screenshot(
    options: BrowserScreenshotOptions,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<BrowserScreenshotResult> {
    return this.executor.enqueueTargetedCommand(
      worktreeId,
      browserPageId,
      async (sessionName, target) => {
        const wc = this.executor.requireTargetWebContents(target)
        const raw = await this.executor.execAgentBrowser(
          sessionName,
          agentBrowserScreenshotArgs(options, { outputDir: app.getPath('temp') }),
          { cliArgv: true }
        )
        const format = options.format ?? 'png'
        return readAgentBrowserScreenshot(raw, format, (bytes) =>
          encodeInCssPixels(bytes, format, wc)
        )
      }
    )
  }

  async fullPageScreenshot(
    format?: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<BrowserScreenshotResult> {
    return this.executor.enqueueTargetedCommand(
      worktreeId,
      browserPageId,
      async (_sessionName, target) => {
        const wc = this.executor.requireTargetWebContents(target)
        try {
          return await captureFullPageScreenshot(wc, format === 'jpeg' ? 'jpeg' : 'png', () =>
            this.executor.browserManager.paintHolds.holdPaintForScreenshot(target.webContentsId)
          )
        } catch (error) {
          throw new BrowserError('browser_error', (error as Error).message)
        }
      }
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
    return this.executor.enqueueTargetedCommand(
      worktreeId,
      browserPageId,
      async (_sessionName, target) => {
        throwIfSignalAborted(signal)
        const wc = this.executor.requireTargetWebContents(target)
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

          const currentTarget = this.executor.resolveCommandTarget(worktreeId, target.browserPageId)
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
          if (!this.executor.getWebContents(target.webContentsId)) {
            throw this.executor.createPageUnavailableError(
              `${ORCA_TAB_SESSION_PREFIX}${target.browserPageId}`
            )
          }
          throw new BrowserError(
            'browser_error',
            `Failed to evaluate in browser page ${target.browserPageId}: ${errorMessage(error)}`
          )
        } finally {
          releaseDebugger()
        }
      },
      { ensureSession: false, pageAction: true, signal }
    )
  }

  async pdf(worktreeId?: string, browserPageId?: string): Promise<BrowserPdfResult> {
    // Native printing avoids helper CDP hangs and lays out undrawn pages without a paint hold.
    return this.executor.enqueueTargetedCommand(
      worktreeId,
      browserPageId,
      async (_sessionName, target) => {
        const wc = this.executor.getWebContents(target.webContentsId)
        if (!wc) {
          throw new BrowserError('browser_no_tab', 'Tab is no longer available')
        }
        const buffer = await readRemoteCliAdmittedPage(wc.id, () =>
          wc.printToPDF({ printBackground: true, preferCSSPageSize: true })
        )
        return { data: buffer.toString('base64') }
      }
    )
  }

  async evaluateAtOrigin(
    params: BrowserEvalAtOriginParams,
    signal?: AbortSignal
  ): Promise<BrowserEvalAtOriginResult> {
    const select = () =>
      findOriginEvalPage(params, this.executor.registeredTabsWithoutPopups(), (id) =>
        this.executor.getWebContents(id)
      )
    const selected = select()
    const { result } = await this.evaluateGuarded(
      {
        browserPageId: selected.browserPageId,
        expectedUrl: selected.url,
        expectedProfileId: params.expectProfileId,
        expression: params.expression
      },
      undefined,
      signal,
      () => {
        const current = select()
        if (
          current.browserPageId !== selected.browserPageId ||
          current.webContentsId !== selected.webContentsId ||
          current.url !== selected.url
        ) {
          throw new BrowserError(
            'browser_eval_document_changed',
            'The selected browser page changed.',
            {
              mayHaveStarted: false
            }
          )
        }
      }
    )
    return { result, browserPageId: selected.browserPageId, profileId: params.expectProfileId }
  }

  async evaluateGuarded(
    params: GuardedBrowserEvalParams,
    worktreeId?: string,
    signal?: AbortSignal,
    recheckSelection?: () => void
  ): Promise<BrowserEvalResult> {
    const evaluation = new GuardedBrowserEvaluation(params)
    const bound = captureRemoteCliBrowserWorkBound()
    try {
      return await this.executor.enqueueTargetedCommand(
        worktreeId,
        params.browserPageId,
        async (_sessionName, target, assertCanDispatch) => {
          throwIfSignalAborted(signal)
          const wc = this.executor.requireTargetWebContents(target)
          const lease = acquireElectronDebugger(wc)
          try {
            return await evaluation.run({
              webContentsId: wc.id,
              readTarget: () => {
                const current = this.executor.resolveCommandTarget(worktreeId, params.browserPageId)
                return {
                  ...current,
                  profileId: browserSessionRegistry.profileIdForSession(wc.session),
                  urls: this.executor.livePageUrls(current)
                }
              },
              send: (method, args) => {
                const pending = sendGuestCdpCommand(wc, method, args)
                return method === 'Runtime.callFunctionOn'
                  ? bound(
                      pending,
                      () =>
                        void wc.debugger.sendCommand('Runtime.terminateExecution').catch(() => {})
                    )
                  : pending
              },
              assertCanDispatch: () => {
                assertCanDispatch()
                recheckSelection?.()
              },
              signal
            })
          } finally {
            lease.release()
          }
        },
        { ensureSession: false, pageAction: true, signal }
      )
    } catch (error) {
      throw evaluation.failure(error)
    }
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
    throw new BrowserError('browser_error', `Screenshot failed: ${errorMessage(error)}`)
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
