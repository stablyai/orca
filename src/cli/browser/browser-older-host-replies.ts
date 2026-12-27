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
import { escapeJsonControls } from './browser-text-for-terminal'

/** Hosts that answer the helper's own output also ignore `limit`, so it is applied here. */
export function readConsoleEntries(
  reply: RpcResultByMethod['browser.console'],
  limit: number | undefined
): BrowserConsoleEntry[] {
  if (typeof reply !== 'object' || 'entries' in reply || !('messages' in reply)) {
    return reply.entries
  }
  return toBrowserConsoleResult(reply, limit).entries.map((entry) => ({
    level: asLine(entry.level),
    text: asText(entry.text)
  }))
}

export function readNetworkEntries(
  reply: RpcResultByMethod['browser.network'],
  limit: number | undefined
): BrowserNetworkEntry[] {
  if (typeof reply !== 'object' || 'entries' in reply || !('requests' in reply)) {
    return reply.entries
  }
  return toBrowserNetworkLogResult(reply, limit).entries.map((entry) => ({
    status: typeof entry.status === 'number' ? entry.status : undefined,
    method: asLine(entry.method),
    url: asUrl(entry.url),
    mimeType: entry.mimeType && asLine(entry.mimeType)
  }))
}

export function readDragEnds(reply: RpcResultByMethod['browser.drag']): {
  from: string
  to: string
} {
  return reply.dragged === true
    ? { from: asLine(reply.source), to: asLine(reply.target) }
    : reply.dragged
}

/** Older hosts name the id only `requestId`. */
export function readInterceptedRequests(
  reply: RpcResultByMethod['browser.intercept.list']
): BrowserInterceptedRequest[] {
  return reply.requests.map((request) =>
    typeof request !== 'object' || 'id' in request || request.requestId === undefined
      ? request
      : {
          ...request,
          id: asLine(request.requestId),
          method: asLine(request.method),
          url: asUrl(request.url),
          resourceType: asLine(request.resourceType)
        }
  )
}

/** Replies are not validated, so a field can be missing or of another type. */
function asText(value: unknown): string {
  return typeof value === 'string' ? value : escapeJsonControls(String(JSON.stringify(value)))
}

function asLine(value: unknown): string {
  return asText(value).replaceAll(/[\r\n]+/g, ' ')
}

/** Drops what URL parsers skip first, so that it cannot hide the Kagi token from the display rule. */
function asUrl(value: unknown): string {
  return asText(value).replaceAll(/[\t\r\n]/g, '')
}
