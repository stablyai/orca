import type { RequestListener } from 'node:http'
import { withBootstrapPairingEndpoint } from './bootstrap-pairing-endpoint'

const PROBE_PATHS = new Set(['/healthz', '/readyz'])

/** Unauthenticated liveness and readiness answers for process supervisors (e.g. Kubernetes probes).
 *  They carry no data: a status code and "ok" or "starting", nothing about the host. */
export function withProbeEndpoints(
  fallback: RequestListener,
  isReady: () => boolean
): RequestListener {
  // A helm-installed server's one-time pairing answer sits beside the probes, on the same port.
  const next = withBootstrapPairingEndpoint(fallback)
  return (request, response) => {
    const path = (request.url ?? '').split('?')[0]
    if (!PROBE_PATHS.has(path) || (request.method !== 'GET' && request.method !== 'HEAD')) {
      next(request, response)
      return
    }
    const ready = path === '/healthz' || isReady()
    response.statusCode = ready ? 200 : 503
    response.setHeader('Content-Type', 'text/plain; charset=utf-8')
    response.setHeader('Cache-Control', 'no-store')
    response.end(request.method === 'HEAD' ? undefined : ready ? 'ok\n' : 'starting\n')
  }
}
