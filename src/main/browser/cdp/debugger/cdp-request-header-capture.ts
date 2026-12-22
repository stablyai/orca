import { maskRequestHeaders } from '../../agent-browser/observation/request-header-mask'

// One hop per URL a request visits. `headers` is null when Chromium reports no network headers for it.
type RequestHop = { url?: string; headers?: Record<string, string> | null }

const REQUEST_HOP_LIMIT = 1000

/** Lookup of the headers the network stack sent for one row of a request log, each hop used once. */
export type SentRequestHeaderLookup = (
  requestId: string | undefined,
  url: string
) => Record<string, string> | undefined

/** Keeps the masked headers Chromium's network stack sent, per request and redirect hop. */
export class CdpRequestHeaderCapture {
  private readonly hopsByRequestId = new Map<string, RequestHop[]>()
  private hopCount = 0

  observe(method: string, params: Record<string, unknown> | undefined): void {
    const extraInfo = method === 'Network.requestWillBeSentExtraInfo'
    if (!extraInfo && method !== 'Network.requestWillBeSent') {
      return
    }
    const requestId = params?.requestId
    if (typeof requestId !== 'string') {
      return
    }
    const hops = this.hopsByRequestId.get(requestId) ?? []
    this.hopsByRequestId.set(requestId, hops)
    if (extraInfo) {
      // The two events arrive in either order, so fill the oldest hop still waiting.
      this.pendingHop(hops, 'headers').headers = maskRequestHeaders(params?.headers) ?? null
    } else {
      const request = params?.request
      const url = request && typeof request === 'object' && 'url' in request ? request.url : ''
      const previous = hops.findLast((hop) => hop.url !== undefined)
      const hop = this.pendingHop(hops, 'url')
      hop.url = typeof url === 'string' ? url : ''
      // A hop without network headers (a cached redirect) may have taken the next hop's.
      if (previous && previous !== hop && params?.redirectHasExtraInfo === false) {
        hop.headers ??= previous.headers
        previous.headers = null
      }
    }
    while (this.hopCount > REQUEST_HOP_LIMIT) {
      const [oldestId, oldest] = this.hopsByRequestId.entries().next().value ?? []
      if (oldestId === undefined || oldestId === requestId) {
        break
      }
      this.hopsByRequestId.delete(oldestId)
      this.hopCount -= oldest?.length ?? 0
    }
  }

  createLookup(): SentRequestHeaderLookup {
    const used = new Set<RequestHop>()
    return (requestId, url) => {
      const hop = (requestId === undefined ? undefined : this.hopsByRequestId.get(requestId))?.find(
        (candidate) => candidate.url === url && !used.has(candidate)
      )
      if (hop) {
        used.add(hop)
      }
      return hop?.headers ?? undefined
    }
  }

  private pendingHop(hops: RequestHop[], field: keyof RequestHop): RequestHop {
    let hop = hops.find((candidate) => candidate[field] === undefined)
    if (!hop) {
      hop = {}
      hops.push(hop)
      this.hopCount += 1
    }
    return hop
  }
}
