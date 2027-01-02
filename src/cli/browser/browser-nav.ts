import { isBlankBrowserUrl } from '#shared/browser/browser-blank-page'
import type { RuntimeRpcSuccess } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { BrowserSnapshotOptions } from '#shared/rpc-contract/browser/browser-observation-params'
import type { BrowserRpcResults } from '#shared/rpc-contract/browser/browser-rpc-results'
import { TOOL_OUTPUT_MAX_CHARS } from '#shared/tool-output-limits'
import type { CommandHandler } from '../dispatch/dispatch'
import {
  formatScreenshot,
  formatSnapshot,
  saveBrowserPdf,
  saveBrowserScreenshot
} from './browser-format'
import { printBrowserResult } from './browser-result-output'
import {
  getOptionalImageFormatFlag,
  getOptionalPositiveIntegerFlag,
  getPresentStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'
import { getBrowserCommandTarget } from './browser-command-target'
import {
  BROWSER_WAIT_DEFAULT_TIMEOUT_MS,
  browserWaitRequestTimeoutMs
} from '#shared/browser/automation/browser-wait-timeout'

function historyBoundary(message: string, url: string | undefined): string {
  return url && !isBlankBrowserUrl(url) ? `${message}. Still on ${url}` : message
}

function serializeTypedEval(response: RuntimeRpcSuccess<BrowserRpcResults['browser.eval']>) {
  const reply = response.result
  const text = reply?.result
  const encoding = reply?.resultEncoding
  // Older desktops cannot distinguish the string "false" from the boolean false.
  if (
    typeof text !== 'string' ||
    text.length > TOOL_OUTPUT_MAX_CHARS ||
    (encoding !== 'string' && encoding !== 'json')
  ) {
    return null
  }
  try {
    const value: unknown = encoding === 'string' ? text : JSON.parse(text)
    // Indenting a deeply nested result can turn 20 KB into megabytes.
    return JSON.stringify({ ...response, result: { ...reply, value } })
  } catch {
    // Keep the original text if the value is malformed or too deep to serialize.
    return null
  }
}

export const BROWSER_NAV_HANDLERS: Record<string, CommandHandler> = {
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
    const result = await client.call('browser.snapshot', {
      ...options,
      ...target
    })
    printBrowserResult(result, json, formatSnapshot)
  },
  screenshot: async ({ flags, client, cwd, json }) => {
    const format = getOptionalImageFormatFlag(flags, 'format')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call('browser.screenshot', {
      format,
      ifChanged: flags.has('if-changed') || undefined,
      annotate: flags.has('annotate') || undefined,
      ...target
    })
    printBrowserResult(saveBrowserScreenshot(result), json, formatScreenshot)
  },
  goto: async ({ flags, client, cwd, json }) => {
    const url = getRequiredStringFlag(flags, 'url')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    // Why: navigation waits for network idle which can exceed the default 15s RPC timeout
    const result = await client.call('browser.goto', { url, ...target }, { timeoutMs: 60_000 })
    printBrowserResult(result, json, (v) => `Navigated to ${v.url} — ${v.title}`)
  },
  back: async ({ flags, client, cwd, json }) => {
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call('browser.back', target)
    printBrowserResult(result, json, (v) =>
      v.moved === false
        ? historyBoundary('No earlier page', v.url)
        : `Back to ${v.url} — ${v.title}`
    )
  },
  reload: async ({ flags, client, cwd, json }) => {
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call('browser.reload', target, {
      timeoutMs: 60_000
    })
    printBrowserResult(result, json, (v) => `Reloaded ${v.url} — ${v.title}`)
  },
  forward: async ({ flags, client, cwd, json }) => {
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call('browser.forward', target)
    printBrowserResult(result, json, (v) => {
      if (v?.moved === false) {
        return historyBoundary('No later page', v.url)
      }
      // Older hosts pass on their browser helper's answer unchecked, so it may have no url.
      const url = v?.url
      return url ? `Navigated forward to ${url}` : 'Navigated forward'
    })
  },
  eval: async ({ flags, client, cwd, json }) => {
    const expression = getRequiredStringFlag(flags, 'expression')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    // Why: server-hosted Chromium returns native JSON values; only Electron pre-serializes them.
    const response = await client.call('browser.eval', { expression, ...target })
    const typed = json && serializeTypedEval(response)
    if (typed) {
      console.log(typed)
      return
    }
    printBrowserResult(response, json, (v) =>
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
    const result = await client.call('browser.scroll', {
      direction,
      amount,
      ...target
    })
    printBrowserResult(result, json, (v) => `Scrolled ${v.scrolled}`)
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
    const asked = { selector, text, url, load, fn, state }
    // A --state is its --selector's. Without one it goes along with each condition, for the browser to refuse.
    const conditions = Object.entries({ load, url, selector, text, fn })
      .filter(([, value]) => value !== undefined)
      .map(([name, value]) => ({
        [name]: value,
        ...(name === 'selector' || selector === undefined ? { state } : {})
      }))
    // The browser looks at one condition per wait, so several are waited for one after the other, in one time budget.
    const waits = conditions.length > 1 ? conditions : [asked]
    const deadline = Date.now() + (timeout ?? BROWSER_WAIT_DEFAULT_TIMEOUT_MS)
    const waitFor = (condition: Partial<typeof asked>) => {
      const waitMs = waits.length > 1 ? Math.max(1, deadline - Date.now()) : timeout
      return client.call(
        'browser.wait',
        { ...condition, timeout: waitMs, ...target },
        { timeoutMs: browserWaitRequestTimeoutMs(waitMs) }
      )
    }
    let result = await waitFor(waits[0])
    for (const condition of waits.slice(1)) {
      const next = await waitFor(condition)
      result = { ...next, result: { ...result.result, ...next.result } }
    }
    printBrowserResult(result, json, (v) => JSON.stringify(v, null, 2))
  },
  pdf: async ({ flags, client, cwd, json }) => {
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call('browser.pdf', target)
    printBrowserResult(saveBrowserPdf(result), json, (v) => `PDF saved to ${v.path}`)
  },
  'full-screenshot': async ({ flags, client, cwd, json }) => {
    const format = getOptionalImageFormatFlag(flags, 'format') ?? 'png'
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call('browser.fullScreenshot', {
      format,
      ...target
    })
    printBrowserResult(saveBrowserScreenshot(result), json, formatScreenshot)
  }
}
