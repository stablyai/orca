import { maskRequestHeaders } from '../../agent-browser/observation/request-header-mask'

// One hop per URL a request visits. `headers` is null when Chromium reports no network headers for it.
type RequestHop = { url?: string; headers?: Record<string, string> | null }

const REQUEST_HOP_LIMIT = 1000

/** Lookup of the headers the network stack sent for one row of a request log, or undefined when unsure. */
export type SentRequestHeaderLookup = (
  requestId: string | undefined,
  url: string
) => Record<string, string> | undefined

/** Keeps the masked headers Chromium's network stack sent, per request and redirect hop. */
export class CdpRequestHeaderCapture {
  // null: events for this request cannot be paired with certainty, so nothing is reported for it.
  private readonly hopsByRequestId = new Map<string, RequestHop[] | null>()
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
    const known = this.hopsByRequestId.get(requestId)
    if (known === null) {
      return
    }
    const hops = known ?? []
    // Re-inserting keeps the request being updated newest, so the limit below can drop the oldest.
    this.hopsByRequestId.delete(requestId)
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
      const cachedRedirect = previous && params?.redirectHasExtraInfo === false
      if (
        // Capture began mid-chain, so headers held here may belong to a hop it never saw.
        (!previous && params?.redirectResponse) ||
        // Headers on both hops of a cached redirect: which later hop owns them is unknown.
        (cachedRedirect && previous.headers && hop.headers)
      ) {
        this.hopCount -= hops.length - 1
        this.hopsByRequestId.set(requestId, null)
      } else if (cachedRedirect) {
        // A hop without network headers (a cached redirect) took the next hop's.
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
      this.hopCount -= oldest?.length ?? 1
    }
  }

  createLookup(): SentRequestHeaderLookup {
    return (requestId, url) => {
      const hops = requestId === undefined ? undefined : this.hopsByRequestId.get(requestId)
      // Headers not yet paired with a request, or a URL visited twice, could belong to another hop.
      if (!hops || hops.some((hop) => hop.url === undefined)) {
        return undefined
      }
      const matches = hops.filter((hop) => hop.url === url)
      return matches.length === 1 ? (matches[0].headers ?? undefined) : undefined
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
