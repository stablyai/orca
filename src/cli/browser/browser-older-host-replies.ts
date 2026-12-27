// Text output reads old and new replies through these; `--json` prints the reply as the host sent it.
// Older replies are also made safe to print: pages choose most of their text, and network URLs can carry the Kagi token.
import {
  toBrowserConsoleResult,
  toBrowserNetworkLogResult
} from '#shared/browser/automation/agent-browser-output'
import { redactKagiSessionToken } from '#shared/browser/navigation/browser-url'
import type {
  BrowserConsoleEntry,
  BrowserInterceptedRequest,
  BrowserNetworkEntry
} from '#shared/browser/runtime/runtime-browser-contracts'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { terminalSafe, terminalSafeLine } from '#shared/terminal/output/terminal-safe-text'

/** Hosts that answer the helper's own output also ignore `limit`, so it is applied here. */
export function readConsoleEntries(
  reply: RpcResultByMethod['browser.console'],
  limit: number | undefined
): BrowserConsoleEntry[] {
  if ('entries' in reply) {
    return reply.entries
  }
  return toBrowserConsoleResult(reply, limit).entries.map((entry) => ({
    level: printableField(entry.level),
    text: printableMessage(entry.text)
  }))
}

export function readNetworkEntries(
  reply: RpcResultByMethod['browser.network'],
  limit: number | undefined
): BrowserNetworkEntry[] {
  if ('entries' in reply) {
    return reply.entries
  }
  return toBrowserNetworkLogResult(reply, limit).entries.map((entry) => ({
    ...entry,
    method: printableField(entry.method),
    url: printableUrl(entry.url),
    mimeType: entry.mimeType && printableField(entry.mimeType)
  }))
}

export function readDragEnds(reply: RpcResultByMethod['browser.drag']): {
  from: string
  to: string
} {
  return reply.dragged === true
    ? { from: printableField(reply.source), to: printableField(reply.target) }
    : reply.dragged
}

/** Older hosts name the id only `requestId`. */
export function readInterceptedRequests(
  reply: RpcResultByMethod['browser.intercept.list']
): BrowserInterceptedRequest[] {
  return reply.requests.map((request) =>
    'id' in request || request.requestId === undefined
      ? request
      : {
          ...request,
          id: printableField(request.requestId),
          method: printableField(request.method),
          url: printableUrl(request.url),
          resourceType: printableField(request.resourceType)
        }
  )
}

// `String`, because these replies are not validated and a missing field must not hide the others.
function printableField(value: string): string {
  return terminalSafeLine(String(value))
}

/** Keeps line breaks, but a bare carriage return would let the message overwrite its own line. */
function printableMessage(value: string): string {
  return terminalSafe(String(value)).replaceAll(/\r\n?/g, '\n')
}

/** Drops what URL parsers skip first, so that it cannot hide the token from the display rule. */
function printableUrl(value: string): string {
  return redactKagiSessionToken(terminalSafe(String(value)).replaceAll(/[\t\r\n]/g, ''))
}
