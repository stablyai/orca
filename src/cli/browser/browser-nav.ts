import type { BrowserSnapshotOptions } from '../../shared/rpc-contract/browser/browser-observation-params'
import type { CommandHandler } from '../dispatch/dispatch'
import {
  formatScreenshot,
  formatSnapshot,
  saveBrowserPdf,
  saveBrowserScreenshot
} from './browser-format'
import { printBrowserResult } from './browser-result-output'
import { browserUrlForDisplay } from './browser-text-for-terminal'
import {
  getOptionalImageFormatFlag,
  getOptionalPositiveIntegerFlag,
  getPresentStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'
import { getBrowserCommandTarget } from './browser-command-target'
import { browserWaitRequestTimeoutMs } from '../../shared/browser/automation/browser-wait-timeout'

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
    printBrowserResult(
      result,
      json,
      (v) => `Navigated to ${browserUrlForDisplay(v.url)} — ${v.title}`
    )
  },
  back: async ({ flags, client, cwd, json }) => {
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call('browser.back', target)
    printBrowserResult(result, json, (v) => `Back to ${browserUrlForDisplay(v.url)} — ${v.title}`)
  },
  reload: async ({ flags, client, cwd, json }) => {
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call('browser.reload', target, {
      timeoutMs: 60_000
    })
    printBrowserResult(result, json, (v) => `Reloaded ${browserUrlForDisplay(v.url)} — ${v.title}`)
  },
  forward: async ({ flags, client, cwd, json }) => {
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call('browser.forward', target)
    printBrowserResult(result, json, (v) => {
      // Older hosts pass on their browser helper's answer unchecked, so it may have no url.
      const url = browserUrlForDisplay(v?.url)
      return url ? `Navigated forward to ${url}` : 'Navigated forward'
    })
  },
  eval: async ({ flags, client, cwd, json }) => {
    const expression = getRequiredStringFlag(flags, 'expression')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    // Why: server-hosted Chromium returns native JSON values; only Electron pre-serializes them.
    const result = await client.call('browser.eval', { expression, ...target })
    printBrowserResult(result, json, (v) =>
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
    const result = await client.call(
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
