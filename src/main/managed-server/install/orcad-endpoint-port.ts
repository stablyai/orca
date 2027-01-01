import type { ServeReadiness } from '../../server/serve-readiness'

export function parseEndpointPort(
  endpoint: string | null | undefined,
  options: { websocketOnly?: boolean } = {}
): number | null {
  if (!endpoint) {
    return null
  }
  try {
    const url = new URL(endpoint)
    const isWs = url.protocol === 'ws:' || url.protocol === 'wss:'
    const isHttp = url.protocol === 'http:' || url.protocol === 'https:'
    if (!isWs && (options.websocketOnly || !isHttp)) {
      return null
    }
    const port = url.port
      ? Number(url.port)
      : url.protocol === 'ws:' || url.protocol === 'http:'
        ? 80
        : 443
    return Number.isInteger(port) && port > 0 && port <= 65_535 ? port : null
  } catch {
    return null
  }
}

export function orcadBoundPort(readiness: Pick<ServeReadiness, 'boundEndpoint'>): number | null {
  return parseEndpointPort(readiness.boundEndpoint)
}
