import type { BrowserScreenshotOptions } from '../../../../shared/rpc-contract/browser/browser-observation-params'
import type {
  BrowserScreenshotResult,
  BrowserCaptureStartResult,
  BrowserCaptureStopResult,
  BrowserConsoleResult,
  BrowserPdfResult,
  BrowserEvalResult
} from '../../../../shared/browser/runtime/runtime-browser-contracts'
import { BrowserError } from '../../../browser/browser-error'
import type { BrowserCommandTargetParams } from './browser-command-contracts'
import type { RuntimeBrowserCommandTargets } from './browser-command-targets'

type BrowserEvalParams = BrowserCommandTargetParams & {
  expression: string
  expectProfileId?: string
  expectedPageId?: string
}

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

  async browserEval(params: BrowserEvalParams, signal?: AbortSignal): Promise<BrowserEvalResult> {
    const target = await this.targets.resolveBrowserCommandTarget(params)
    if (params.expectProfileId !== undefined) {
      const { expectedPageId, expectUrl } = params
      if (!expectedPageId || !expectUrl || target.browserPageId !== expectedPageId) {
        throw new BrowserError(
          'invalid_argument',
          'Guarded eval requires the exact browser page ID and URL from `orca browser tab list --json`.',
          { mayHaveStarted: false }
        )
      }
      return this.targets.requireAgentBrowserBridge().evaluateGuarded(
        {
          expression: params.expression,
          browserPageId: expectedPageId,
          expectedUrl: expectUrl,
          expectedProfileId: params.expectProfileId
        },
        target.worktreeId,
        signal
      )
    }
    return this.targets
      .requireAgentBrowserBridge()
      .evaluate(params.expression, target.worktreeId, target.browserPageId, signal)
  }
}
