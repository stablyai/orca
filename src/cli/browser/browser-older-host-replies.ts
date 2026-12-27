// Text output reads old and new replies through these; `--json` prints the reply as the host sent it.
// Older replies are also made safe to print: pages choose most of their text, which can carry terminal controls and the Kagi token.
import {
  toBrowserConsoleResult,
  toBrowserNetworkLogResult
} from '#shared/browser/automation/agent-browser-output'
import { redactKagiSessionToken } from '#shared/browser/navigation/browser-url'
import { redactKagiSessionTokensInText } from '#shared/browser/navigation/kagi-token-text'
import type {
  BrowserConsoleEntry,
  BrowserInterceptedRequest,
  BrowserNetworkEntry
} from '#shared/browser/runtime/runtime-browser-contracts'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { terminalSafe, terminalSafeLine } from '#shared/terminal/output/terminal-safe-text'
import { browserUrlForDisplay } from './browser-text-for-terminal'

/** Hosts that answer the helper's own output also ignore `limit`, so it is applied here. */
export function readConsoleEntries(
  reply: RpcResultByMethod['browser.console'],
  limit: number | undefined
): BrowserConsoleEntry[] {
  if (typeof reply !== 'object' || 'entries' in reply || !('messages' in reply)) {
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
  if (typeof reply !== 'object' || 'entries' in reply || !('requests' in reply)) {
    return reply.entries.map((entry) => ({ ...entry, url: browserUrlForDisplay(entry.url) }))
  }
  return toBrowserNetworkLogResult(reply, limit).entries.map((entry) => ({
    status: typeof entry.status === 'number' ? entry.status : undefined,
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
    typeof request !== 'object' || 'id' in request || request.requestId === undefined
      ? { ...request, url: browserUrlForDisplay(request.url) }
      : {
          ...request,
          id: printableField(request.requestId),
          method: printableField(request.method),
          url: printableUrl(request.url),
          resourceType: printableField(request.resourceType)
        }
  )
}

/** Replies are not validated, so a field can be missing or of another type. */
function asText(value: unknown): string {
  return typeof value === 'string' ? value : String(JSON.stringify(value))
}

function printableField(value: unknown): string {
  return redactKagiSessionTokensInText(terminalSafeLine(asText(value)))
}

/** Keeps line breaks, but a bare carriage return would let the message overwrite its own line. */
function printableMessage(value: unknown): string {
  return redactKagiSessionTokensInText(terminalSafe(asText(value)).replaceAll(/\r\n?/g, '\n'))
}

/** Drops what URL parsers skip first, so that it cannot hide the token from the display rule. */
function printableUrl(value: unknown): string {
  const url = terminalSafe(asText(value)).replaceAll(/[\t\r\n]/g, '')
  return redactKagiSessionTokensInText(redactKagiSessionToken(url))
}
