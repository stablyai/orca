import type { IncomingMessage, ServerResponse } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { pipeline } from 'node:stream'
import { refuse } from './credential-gateway-access'
import { boundUpstream, logStreamEnd } from './credential-gateway-request-limits'

const REGISTRY_HOST = 'registry.npmjs.org'
const REGISTRY_URL = `https://${REGISTRY_HOST}/`
/** Sent by the host's forwarder: the address its tools use for the credential gateway, e.g. http://127.0.0.1:6791. */
export const GATEWAY_BASE_HEADER = 'x-orca-credential-gateway-base'
/** The header under its name before the rename, from a host still on that build. */
export const LEGACY_GATEWAY_BASE_HEADER = 'x-orca-relay-base'
const MAX_METADATA_BYTES = 64 * 1024 * 1024
const PATH = /^\/npm\/[A-Za-z0-9@%._\-/]*$/

/** Package metadata names tarballs on the registry itself; they are pointed back through the credential gateway. */
function rewritesTarballs(contentType: string | undefined): boolean {
  return /json/.test(contentType ?? '')
}

/** `/npm/…`: reads from the public registry (no publish, no login), tarball links kept on the credential gateway. */
export function gatewayNpm(
  req: IncomingMessage,
  res: ServerResponse,
  ownUrl: string,
  log?: (line: string) => void
): void {
  const path = (req.url ?? '').split('?')[0]
  if (
    (req.method !== 'GET' && req.method !== 'HEAD') ||
    !PATH.test(path) ||
    path.includes('/../')
  ) {
    refuse(res, 403, 'The credential gateway carries only registry reads.')
    return
  }
  const base = req.headers[GATEWAY_BASE_HEADER] ?? req.headers[LEGACY_GATEWAY_BASE_HEADER]
  const gatewayBase = `${typeof base === 'string' && /^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(base) ? base : ownUrl}/npm/`
  const upstream = httpsRequest(
    {
      host: REGISTRY_HOST,
      path: (req.url ?? '').slice('/npm'.length),
      method: req.method,
      headers: {
        host: REGISTRY_HOST,
        accept: req.headers.accept ?? 'application/json',
        'user-agent': req.headers['user-agent'] ?? 'orca-credential-gateway'
      }
    },
    (answer) => {
      const contentType = answer.headers['content-type']
      if (!rewritesTarballs(contentType)) {
        res.writeHead(answer.statusCode ?? 502, {
          'content-type': contentType ?? 'application/octet-stream'
        })
        pipeline(answer, res, logStreamEnd(log, 'registry read'))
        return
      }
      const chunks: Buffer[] = []
      let size = 0
      answer.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size <= MAX_METADATA_BYTES) {
          chunks.push(chunk)
        }
      })
      answer.on('end', () => {
        if (size > MAX_METADATA_BYTES) {
          refuse(res, 502, 'The package metadata is too large for the credential gateway.')
          return
        }
        const body = Buffer.concat(chunks).toString('utf8').split(REGISTRY_URL).join(gatewayBase)
        res.writeHead(answer.statusCode ?? 502, {
          'content-type': contentType ?? 'application/json'
        })
        res.end(body)
      })
      answer.on('error', () => refuse(res, 502, 'The registry answer broke off.'))
    }
  )
  upstream.on('error', () =>
    refuse(res, 502, 'The credential gateway could not reach the registry.')
  )
  boundUpstream(upstream, res)
  upstream.end()
}
