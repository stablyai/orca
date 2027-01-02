import type { BrowserCaptureStopResult } from '#shared/browser/runtime/runtime-browser-contracts'
import type { CommandHandler } from '../dispatch/dispatch'
import { printBrowserResult } from './browser-result-output'
import { getOptionalPositiveIntegerFlag, getPresentNonBlankStringFlag } from '../arguments/flags'
import { getBrowserCommandTarget } from './browser-command-target'
import {
  readConsoleEntries,
  readInterceptedRequests,
  readNetworkEntries
} from './browser-older-host-replies'

// The file is on the host, which a caller may reach from another computer.
function formatCaptureStop({ path, requestCount }: Partial<BrowserCaptureStopResult>): string {
  return path === undefined || requestCount === undefined
    ? 'Capture stopped'
    : `Capture stopped. The computer running Orca saved ${requestCount} ${requestCount === 1 ? 'request' : 'requests'} to ${path}`
}

export const BROWSER_CAPTURE_HANDLERS: Record<string, CommandHandler> = {
  'intercept enable': async ({ flags, client, cwd, json }) => {
    const params: Record<string, unknown> = {}
    const patternsStr = getPresentNonBlankStringFlag(flags, 'patterns')
    if (patternsStr) {
      params.patterns = patternsStr.split(',').map((p) => p.trim())
    }
    Object.assign(params, await getBrowserCommandTarget(flags, cwd, client))
    const result = await client.call('browser.intercept.enable', params)
    printBrowserResult(
      result,
      json,
      (v) => `Interception enabled for: ${(v.patterns ?? []).join(', ') || '*'}`
    )
  },
  'intercept disable': async ({ flags, client, cwd, json }) => {
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call('browser.intercept.disable', target)
    printBrowserResult(result, json, () => 'Interception disabled')
  },
  'intercept list': async ({ flags, client, cwd, json }) => {
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call('browser.intercept.list', target)
    printBrowserResult(result, json, (v) => {
      if (v.requests.length === 0) {
        return 'No paused requests'
      }
      return readInterceptedRequests(v)
        .map((r) => `[${r.id}] ${r.method} ${r.url} (${r.resourceType})`)
        .join('\n')
    })
  },
  'capture start': async ({ flags, client, cwd, json }) => {
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call('browser.capture.start', target)
    printBrowserResult(result, json, () => 'Capture started (console + network)')
  },
  'capture stop': async ({ flags, client, cwd, json }) => {
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call('browser.capture.stop', target)
    printBrowserResult(result, json, formatCaptureStop)
  },
  console: async ({ flags, client, cwd, json }) => {
    const params: Record<string, unknown> = {}
    const limit = getOptionalPositiveIntegerFlag(flags, 'limit')
    if (limit !== undefined) {
      params.limit = limit
    }
    Object.assign(params, await getBrowserCommandTarget(flags, cwd, client))
    const result = await client.call('browser.console', params)
    printBrowserResult(result, json, (v) => {
      const entries = readConsoleEntries(v, limit)
      if (entries.length === 0) {
        return 'No console entries'
      }
      return entries.map((e) => `[${e.level}] ${e.text}`).join('\n')
    })
  },
  network: async ({ flags, client, cwd, json }) => {
    const params: Record<string, unknown> = {}
    const limit = getOptionalPositiveIntegerFlag(flags, 'limit')
    if (limit !== undefined) {
      params.limit = limit
    }
    Object.assign(params, await getBrowserCommandTarget(flags, cwd, client))
    const result = await client.call('browser.network', params)
    printBrowserResult(result, json, (v) => {
      const entries = readNetworkEntries(v, limit)
      if (entries.length === 0) {
        return 'No network entries'
      }
      return entries
        .map(
          (e) => `${e.status ?? '-'} ${e.method} ${e.url}${e.mimeType ? ` (${e.mimeType})` : ''}`
        )
        .join('\n')
    })
  }
}
