// Text output reads old and new replies through these; `--json` prints the reply as the host sent it.
import {
  toBrowserConsoleResult,
  toBrowserNetworkLogResult
} from '#shared/browser/automation/agent-browser-output'
import type {
  BrowserConsoleEntry,
  BrowserInterceptedRequest,
  BrowserNetworkEntry
} from '#shared/browser/runtime/runtime-browser-contracts'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

/** Hosts that answer the helper's own output also ignore `limit`, so it is applied here. */
export function readConsoleEntries(
  reply: RpcResultByMethod['browser.console'],
  limit: number | undefined
): BrowserConsoleEntry[] {
  return 'messages' in reply ? toBrowserConsoleResult(reply, limit).entries : reply.entries
}

export function readNetworkEntries(
  reply: RpcResultByMethod['browser.network'],
  limit: number | undefined
): BrowserNetworkEntry[] {
  return 'requests' in reply ? toBrowserNetworkLogResult(reply, limit).entries : reply.entries
}

export function readDragEnds(reply: RpcResultByMethod['browser.drag']): {
  from: string
  to: string
} {
  return 'source' in reply ? { from: reply.source, to: reply.target } : reply.dragged
}

export function interceptedRequestId(request: BrowserInterceptedRequest): string | undefined {
  return request.id ?? request.requestId
}
