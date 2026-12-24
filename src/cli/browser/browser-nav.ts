import type { BrowserSnapshotOptions } from '../../shared/rpc-contract/browser/browser-observation-params'
import type {
  BrowserBackResult,
  BrowserGotoResult,
  BrowserPdfResult,
  BrowserReloadResult,
  BrowserScreenshotResult,
  BrowserScrollResult,
  BrowserSnapshotResult,
  BrowserWaitResult
} from '../../shared/browser/runtime/runtime-browser-contracts'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import {
  formatScreenshot,
  formatSnapshot,
  saveBrowserPdf,
  saveBrowserScreenshot
} from './browser-format'
import { printResult } from '../output/command-result-output'
import {
  getOptionalImageFormatFlag,
  getOptionalPositiveIntegerFlag,
  getPresentStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import {
  RuntimeClientError,
  RuntimeRpcFailureError,
  RuntimeStagedReplyReadError
} from '../runtime/connection/types'
import {
  assertBrowserExpectUrlSupported,
  getBrowserCommandTarget,
  getBrowserPageTarget
} from './browser-command-target'
import { isRecord } from '../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import { isAbsoluteBrowserUrl } from '../../shared/browser/client-hosting/browser-expected-url'
import {
  BROWSER_EVAL_ORIGIN_METHOD,
  isBrowserEvalOriginId,
  isExactHttpsOrigin,
  originEvalOutcome
} from '../../shared/browser/automation/browser-eval-origin'
import { isLocalEnvironmentSelector } from '../hosts/local-environment-selector'
import { browserWaitRequestTimeoutMs } from '../../shared/browser/automation/browser-wait-timeout'

const EVAL_ADMISSION_REFUSALS = new Set([
  'invalid_argument',
  'forbidden',
  'unauthorized',
  'method_not_found',
  'method_not_supported'
])

async function evaluateWithProfile({ flags, client, cwd }: HandlerContext) {
  let submitted = false
  try {
    const expression = getRequiredStringFlag(flags, 'expression')
    const expectProfileId = getRequiredStringFlag(flags, 'expect-profile')
    const page = getPresentStringFlag(flags, 'page')
    const expectUrl = getPresentStringFlag(flags, 'expect-url')
    if (!page || !expectUrl) {
      throw new RuntimeClientError(
        'invalid_argument',
        '--expect-profile requires --page and --expect-url'
      )
    }
    if (!isAbsoluteBrowserUrl(expectUrl)) {
      throw new RuntimeClientError('invalid_argument', '--expect-url must be an absolute URL')
    }
    const target = await getBrowserPageTarget(flags, page, cwd, client)
    const params = { expression, ...target, expectProfileId, expectUrl }
    return await client.call<{ result: unknown }>('browser.evalGuarded', params, {
      requestSelection: {
        paramsForStatus: (status) => {
          assertBrowserExpectUrlSupported(isRecord(status) ? status.capabilities : undefined)
          return params
        },
        onDispatch: () => {
          submitted = true
        }
      }
    })
  } catch (error) {
    const data = error instanceof RuntimeClientError && isRecord(error.data) ? error.data : {}
    if (error instanceof RuntimeRpcFailureError) {
      const readingStagedReply = error instanceof RuntimeStagedReplyReadError
      if (submitted && !readingStagedReply && typeof data.mayHaveStarted === 'boolean') {
        throw error
      }
      throw new RuntimeRpcFailureError({
        ...error.response,
        error: {
          ...error.response.error,
          data: {
            ...data,
            mayHaveStarted:
              readingStagedReply || (submitted && !EVAL_ADMISSION_REFUSALS.has(error.code))
          }
        }
      })
    }
    throw new RuntimeClientError(
      error instanceof RuntimeClientError ? error.code : 'runtime_error',
      error instanceof Error ? error.message : String(error),
      { ...data, mayHaveStarted: submitted }
    )
  }
}

async function evaluateAtOrigin(context: HandlerContext): Promise<void> {
  const { flags } = context
  if (
    flags.has('pairing-code') ||
    (flags.has('environment') && !isLocalEnvironmentSelector(flags.get('environment')))
  ) {
    throw new RuntimeClientError(
      'browser_eval_guard_unsupported',
      'Origin eval requires a local browser.'
    )
  }
  const expression = getRequiredStringFlag(flags, 'expression')
  const expectOrigin = getRequiredStringFlag(flags, 'expect-origin')
  const expectProfileId = getRequiredStringFlag(flags, 'expect-profile')
  if (!isExactHttpsOrigin(expectOrigin) || !isBrowserEvalOriginId(expectProfileId)) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Pass a canonical HTTPS origin and a profile ID.'
    )
  }
  const params = { expression, expectOrigin, expectProfileId }
  let submitted = false
  try {
    const { result } = await context.client.call<unknown>(BROWSER_EVAL_ORIGIN_METHOD, params, {
      requestSelection: {
        paramsForStatus: () => params,
        onDispatch: () => {
          submitted = true
        }
      }
    })
    if (
      !isRecord(result) ||
      typeof result.result !== 'string' ||
      !isBrowserEvalOriginId(result.browserPageId) ||
      result.profileId !== expectProfileId
    ) {
      throw new RuntimeClientError('browser_eval_error', 'The origin eval result was invalid.')
    }
    console.log(
      JSON.stringify({
        ok: true,
        result: {
          result: result.result,
          browserPageId: result.browserPageId,
          profileId: expectProfileId
        }
      })
    )
  } catch (error) {
    const code = error instanceof RuntimeClientError ? error.code : 'browser_eval_error'
    const mayHaveStarted =
      submitted &&
      (error instanceof RuntimeRpcFailureError
        ? (originEvalOutcome(error.data) ?? !EVAL_ADMISSION_REFUSALS.has(code))
        : true)
    throw new RuntimeClientError(code, '', { mayHaveStarted })
  }
}

export const BROWSER_NAV_HANDLERS: Record<string, CommandHandler> = {
  'eval-origin': evaluateAtOrigin,
  snapshot: async ({ flags, client, cwd, json }) => {
    const options: BrowserSnapshotOptions = {
      interactive: flags.has('interactive') || undefined,
      compact: flags.has('compact') || undefined,
      depth: getOptionalPositiveIntegerFlag(flags, 'depth'),
      selector: getPresentStringFlag(flags, 'selector'),
      urls: flags.has('urls') || undefined,
      delta: flags.has('delta') || undefined,
      full: flags.has('full') || undefined
    }
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<BrowserSnapshotResult>('browser.snapshot', {
      ...options,
      ...target
    })
    printResult(result, json, formatSnapshot)
  },
  screenshot: async ({ flags, client, cwd, json }) => {
    const format = getOptionalImageFormatFlag(flags, 'format')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<BrowserScreenshotResult>('browser.screenshot', {
      format,
      ifChanged: flags.has('if-changed') || undefined,
      annotate: flags.has('annotate') || undefined,
      ...target
    })
    printResult(saveBrowserScreenshot(result), json, formatScreenshot)
  },
  goto: async ({ flags, client, cwd, json }) => {
    const url = getRequiredStringFlag(flags, 'url')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    // Why: navigation waits for network idle which can exceed the default 15s RPC timeout
    const result = await client.call<BrowserGotoResult>(
      'browser.goto',
      { url, ...target },
      { timeoutMs: 60_000 }
    )
    printResult(result, json, (v) => `Navigated to ${v.url} — ${v.title}`)
  },
  back: async ({ flags, client, cwd, json }) => {
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<BrowserBackResult>('browser.back', target)
    printResult(result, json, (v) => `Back to ${v.url} — ${v.title}`)
  },
  reload: async ({ flags, client, cwd, json }) => {
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<BrowserReloadResult>('browser.reload', target, {
      timeoutMs: 60_000
    })
    printResult(result, json, (v) => `Reloaded ${v.url} — ${v.title}`)
  },
  forward: async ({ flags, client, cwd, json }) => {
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<unknown>('browser.forward', target)
    printResult(result, json, (v) => {
      const url = (v as { url?: string } | null | undefined)?.url
      return url ? `Navigated forward to ${url}` : 'Navigated forward'
    })
  },
  eval: async (context) => {
    const { flags, client, cwd, json } = context
    const result = flags.has('expect-profile')
      ? await evaluateWithProfile(context)
      : await client.call<{ result: unknown }>('browser.eval', {
          expression: getRequiredStringFlag(flags, 'expression'),
          ...(await getBrowserCommandTarget(flags, cwd, client))
        })
    printResult(result, json, (v) =>
      typeof v.result === 'object' && v.result !== null
        ? JSON.stringify(v.result)
        : String(v.result)
    )
  },
  scroll: async ({ flags, client, cwd, json }) => {
    const direction = getRequiredStringFlag(flags, 'direction')
    if (direction !== 'up' && direction !== 'down') {
      throw new RuntimeClientError('invalid_argument', '--direction must be "up" or "down"')
    }
    const amount = getOptionalPositiveIntegerFlag(flags, 'amount')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<BrowserScrollResult>('browser.scroll', {
      direction,
      amount,
      ...target
    })
    printResult(result, json, (v) => `Scrolled ${v.scrolled}`)
  },
  wait: async ({ flags, client, cwd, json }) => {
    const selector = getPresentStringFlag(flags, 'selector')
    const timeout = getOptionalPositiveIntegerFlag(flags, 'timeout')
    const text = getPresentStringFlag(flags, 'text')
    const url = getPresentStringFlag(flags, 'url')
    const load = getPresentStringFlag(flags, 'load')
    const fn = getPresentStringFlag(flags, 'fn')
    const state = getPresentStringFlag(flags, 'state')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<BrowserWaitResult>(
      'browser.wait',
      {
        selector,
        timeout,
        text,
        url,
        load,
        fn,
        state,
        ...target
      },
      { timeoutMs: browserWaitRequestTimeoutMs(timeout) }
    )
    printResult(result, json, (v) => JSON.stringify(v, null, 2))
  },
  pdf: async ({ flags, client, cwd, json }) => {
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<BrowserPdfResult>('browser.pdf', target)
    printResult(saveBrowserPdf(result), json, (v) => `PDF saved to ${v.path}`)
  },
  'full-screenshot': async ({ flags, client, cwd, json }) => {
    const format = getOptionalImageFormatFlag(flags, 'format') ?? 'png'
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<BrowserScreenshotResult>('browser.fullScreenshot', {
      format,
      ...target
    })
    printResult(saveBrowserScreenshot(result), json, formatScreenshot)
  }
}
