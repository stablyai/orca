import type {
  BrowserConsoleEntry,
  BrowserConsoleResult,
  BrowserInterceptedRequest,
  BrowserNetworkEntry,
  BrowserNetworkLogResult
} from '../../../../shared/browser/runtime/runtime-browser-contracts'

// Shapes agent-browser prints for `console --json` and `network requests --json` (checked against 0.45).
export type AgentBrowserConsoleOutput = { messages: { type: string; text: string }[] }
export type AgentBrowserNetworkOutput = {
  requests: {
    requestId: string
    url: string
    method: string
    headers: Record<string, string>
    resourceType: string
    status?: number
    mimeType?: string
    timestamp?: number
  }[]
}

function keepLast<T, U>(
  items: T[],
  limit: number | undefined,
  toEntry: (item: T) => U
): { entries: U[]; truncated: boolean } {
  const truncated = limit !== undefined && items.length > limit
  return { entries: (truncated ? items.slice(-limit) : items).map(toEntry), truncated }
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

export function toBrowserNetworkLogResult(
  output: AgentBrowserNetworkOutput,
  limit: number | undefined
): BrowserNetworkLogResult {
  return keepLast(output.requests, limit, (r): BrowserNetworkEntry => ({
    url: r.url,
    method: r.method,
    status: r.status,
    mimeType: r.mimeType,
    timestamp: r.timestamp
  }))
}

export function toBrowserInterceptedRequests(output: AgentBrowserNetworkOutput): {
  requests: BrowserInterceptedRequest[]
} {
  return { requests: output.requests.map((r) => ({ ...r, id: r.requestId })) }
}
