import { toBrowserNetworkLogResult } from '#shared/browser/automation/agent-browser-output'
import type { BrowserNetworkLogResult } from '#shared/browser/runtime/runtime-browser-contracts'
import type { CdpRequestHeaderCapture } from '../../cdp/debugger/cdp-request-header-capture'
import { MAX_REQUEST_HEADERS, maskRequestHeaders } from './request-header-mask'

// agent-browser 0.45 rows; `headers` holds only what the page set, before the network stack.
type NetworkRow = {
  url: string
  method: string
  status?: number
  requestId?: string
  headers?: unknown
}

function isNetworkOutput(output: unknown): output is { requests: NetworkRow[] } {
  return (
    typeof output === 'object' &&
    output !== null &&
    'requests' in output &&
    Array.isArray(output.requests)
  )
}

/**
 * `output` is agent-browser's `network requests --json` data, whose rows carry raw header values.
 * Stays in the main process so those values are masked before the reply leaves it.
 */
export function toBrowserNetworkLogWithRequestHeaders(
  output: unknown,
  limit: number | undefined,
  capture: CdpRequestHeaderCapture | undefined
): BrowserNetworkLogResult {
  if (!isNetworkOutput(output)) {
    throw new Error('agent-browser returned an unexpected network log')
  }
  const result = toBrowserNetworkLogResult(output, limit)
  const sentHeaders = capture?.createLookup()
  // The result keeps the newest rows, so its entries line up with the end of the list.
  const rows = output.requests.slice(output.requests.length - result.entries.length)
  result.entries.forEach((entry, index) => {
    const r = rows[index]
    const sent = sentHeaders?.(r.requestId, r.url)
    const headers = sent ?? maskRequestHeaders(r.headers)
    if (headers) {
      entry.requestHeaders = headers
      // Not for a list cut at the cap, nor before a status: a pending row may hold the next hop's headers.
      entry.requestHeadersComplete =
        sent !== undefined &&
        typeof r.status === 'number' &&
        Object.keys(headers).length < MAX_REQUEST_HEADERS
    }
  })
  return result
}
