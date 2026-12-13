import type { BrowserScreenshotOptions } from '../../../../shared/rpc-contract/browser/browser-observation-params'
import type {
  BrowserScreenshotResult,
  BrowserCaptureStartResult,
  BrowserCaptureStopResult,
  BrowserConsoleResult,
  BrowserPdfResult,
  BrowserEvalResult,
  BrowserCopySelectionResult
} from '../../../../shared/browser/runtime/runtime-browser-contracts'
import {
  buildRemoteClipboardCommandExpression,
  readRemoteClipboardCommandResult
} from '../../../../shared/browser/runtime/remote-browser-clipboard-command'
import type { BrowserCommandTargetParams } from './browser-command-contracts'
import type { RuntimeBrowserCommandTargets } from './browser-command-targets'

export class RuntimeBrowserCapture {
  constructor(
    private readonly targets: Pick<
      RuntimeBrowserCommandTargets,
      'requireAgentBrowserBridge' | 'resolveBrowserCommandTarget'
    >
  ) {}

  async browserScreenshot(
    params: BrowserScreenshotOptions & BrowserCommandTargetParams
  ): Promise<BrowserScreenshotResult> {
    const target = await this.targets.resolveBrowserCommandTarget(params)
    return this.targets
      .requireAgentBrowserBridge()
      .screenshot(params, target.worktreeId, target.browserPageId)
  }

  async browserPdf(params: BrowserCommandTargetParams): Promise<BrowserPdfResult> {
    const target = await this.targets.resolveBrowserCommandTarget(params)
    return this.targets.requireAgentBrowserBridge().pdf(target.worktreeId, target.browserPageId)
  }

  async browserFullScreenshot(
    params: {
      format?: 'png' | 'jpeg'
    } & BrowserCommandTargetParams
  ): Promise<BrowserScreenshotResult> {
    const target = await this.targets.resolveBrowserCommandTarget(params)
    return this.targets
      .requireAgentBrowserBridge()
      .fullPageScreenshot(params.format, target.worktreeId, target.browserPageId)
  }

  async browserCaptureStart(
    params: BrowserCommandTargetParams
  ): Promise<BrowserCaptureStartResult> {
    const target = await this.targets.resolveBrowserCommandTarget(params)
    return this.targets
      .requireAgentBrowserBridge()
      .captureStart(target.worktreeId, target.browserPageId)
  }

  async browserCaptureStop(params: BrowserCommandTargetParams): Promise<BrowserCaptureStopResult> {
    const target = await this.targets.resolveBrowserCommandTarget(params)
    return this.targets
      .requireAgentBrowserBridge()
      .captureStop(target.worktreeId, target.browserPageId)
  }

  async browserConsoleLog(
    params: { limit?: number } & BrowserCommandTargetParams
  ): Promise<BrowserConsoleResult> {
    const target = await this.targets.resolveBrowserCommandTarget(params)
    return this.targets
      .requireAgentBrowserBridge()
      .consoleLog(params.limit, target.worktreeId, target.browserPageId)
  }

  async browserEval(
    params: { expression: string } & BrowserCommandTargetParams,
    signal?: AbortSignal
  ): Promise<BrowserEvalResult> {
    const target = await this.targets.resolveBrowserCommandTarget(params)
    return this.targets
      .requireAgentBrowserBridge()
      .evaluate(params.expression, target.worktreeId, target.browserPageId, signal)
  }

  /** Reads the page's selection through the shared copy script; unlike browser.eval, a caller cannot supply script. */
  async browserCopySelection(
    params: BrowserCommandTargetParams,
    signal?: AbortSignal
  ): Promise<BrowserCopySelectionResult> {
    const target = await this.targets.resolveBrowserCommandTarget(params)
    const evaluated = await this.targets
      .requireAgentBrowserBridge()
      .evaluate(
        buildRemoteClipboardCommandExpression('copy', null, ''),
        target.worktreeId,
        target.browserPageId,
        signal
      )
    const { text, tooLarge, forwardKeypress } = readRemoteClipboardCommandResult(evaluated)
    return { text, tooLarge, forwardKeypress }
  }
}
