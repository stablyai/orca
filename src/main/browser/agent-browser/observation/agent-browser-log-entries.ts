import type {
  BrowserConsoleEntry,
  BrowserConsoleResult,
  BrowserNetworkEntry,
  BrowserNetworkLogResult
} from '../../../../shared/browser/runtime/runtime-browser-contracts'
import type { CdpRequestHeaderCapture } from '../../cdp/debugger/cdp-request-header-capture'
import { MAX_REQUEST_HEADERS, maskRequestHeaders } from './request-header-mask'

// Shapes agent-browser prints for `console --json` and `network requests --json` (0.27 and 0.41).
export type AgentBrowserConsoleOutput = { messages: { type: string; text: string }[] }
export type AgentBrowserNetworkOutput = {
  requests: {
    url: string
    method: string
    status?: number
    mimeType?: string
    timestamp?: number
    // 0.45 adds these; `headers` holds only what the page set, before the network stack.
    requestId?: string
    headers?: unknown
  }[]
}

/** Falsy leaves request headers out; `capture` supplies the headers the network stack sent. */
type NetworkLogRequestHeaders = { capture?: CdpRequestHeaderCapture } | false

function keepLast<T, U>(
  items: T[],
  limit: number | undefined,
  toEntry: (item: T) => U
): { entries: U[]; truncated: boolean } {
  const truncated = limit !== undefined && items.length > limit
  return {
    entries: (truncated ? items.slice(Math.ceil(items.length - limit)) : items).map(toEntry),
    truncated
  }
}

function isAgentBrowserNetworkOutput(output: unknown): output is AgentBrowserNetworkOutput {
  return (
    typeof output === 'object' &&
    output !== null &&
    'requests' in output &&
    Array.isArray(output.requests)
  )
}

export function toBrowserConsoleResult(
  output: AgentBrowserConsoleOutput,
  limit: number | undefined
): BrowserConsoleResult {
  return keepLast(output.messages, limit, (m): BrowserConsoleEntry => ({
    level: m.type,
    text: m.text
  }))
}

/** `output` is agent-browser's `network requests --json` data, whose rows carry raw header values. */
export function toBrowserNetworkLogResult(
  output: unknown,
  limit: number | undefined,
  requestHeaders?: NetworkLogRequestHeaders
): BrowserNetworkLogResult {
  if (!isAgentBrowserNetworkOutput(output)) {
    throw new Error('agent-browser returned an unexpected network log')
  }
  const sentHeaders = requestHeaders ? requestHeaders.capture?.createLookup() : undefined
  const entries = output.requests.map((r): BrowserNetworkEntry => {
    const entry: BrowserNetworkEntry = {
      url: r.url,
      method: r.method,
      status: r.status,
      mimeType: r.mimeType,
      timestamp: r.timestamp
    }
    if (requestHeaders) {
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
    }
    return entry
  })
  return keepLast(entries, limit, (entry) => entry)
}
