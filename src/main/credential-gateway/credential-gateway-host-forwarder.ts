import { readFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { pipeline } from 'node:stream'
import { credentialGatewayEnv } from './credential-gateway-env'
import { GATEWAY_BASE_HEADER, LEGACY_GATEWAY_BASE_HEADER } from './credential-gateway-npm'

/** What a worker host holds to reach its coordinator's gateway: its own client certificate (made and
 *  kept on this host at join), the credential gateway's CA, and the credential gateway address it was given. */
export type GatewayClientMaterial = {
  certPath: string
  keyPath: string
  caPath: string
  gatewayUrl: string
}

type MaterialReader = () => Promise<GatewayClientMaterial | null>

// Until placement's join installs its reader, a host has no client certificate and no forwarder.
let readMaterial: MaterialReader = async () => null

export function installGatewayClientMaterial(reader: MaterialReader | null): void {
  readMaterial = reader ?? (async () => null)
}

// Hop-by-hop headers stay here; everything else (the launch token included) goes to the credential gateway.
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'host'
])

function forwardedHeaders(
  incoming: IncomingMessage['headers'],
  host: string
): Record<string, string> {
  const headers: Record<string, string> = {}
  for (const [name, value] of Object.entries(incoming)) {
    if (value !== undefined && !HOP_BY_HOP.has(name.toLowerCase())) {
      headers[name] = Array.isArray(value) ? value.join(', ') : value
    }
  }
  headers.host = host
  return headers
}

type Tls = { cert: Buffer; key: Buffer; ca: Buffer; gateway: URL }

/** Read for every request, so a certificate renewed at join is used at once. */
async function loadTls(material: GatewayClientMaterial): Promise<Tls> {
  const [cert, key, ca] = await Promise.all(
    [material.certPath, material.keyPath, material.caPath].map((path) => readFile(path))
  )
  return { cert, key, ca, gateway: new URL(material.gatewayUrl) }
}

function answerUnavailable(res: ServerResponse, type: string): void {
  // A retryable error: the agent holds and tries again, as with the coordinator down.
  if (!res.headersSent) {
    res.writeHead(503, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ type: 'error', error: { type } }))
  } else {
    res.destroy()
  }
}

/** The credential gateway's answer without the hop-by-hop headers of the connection it came over. */
function answerHeaders(headers: IncomingMessage['headers']): IncomingMessage['headers'] {
  return Object.fromEntries(
    Object.entries(headers).filter(([name]) => !HOP_BY_HOP.has(name.toLowerCase()))
  )
}

function forward(tls: Tls, req: IncomingMessage, res: ServerResponse, ownUrl: string): void {
  const upstream = httpsRequest(
    {
      host: tls.gateway.hostname.replace(/^\[|\]$/g, ''),
      port: tls.gateway.port || 443,
      path: req.url ?? '/',
      method: req.method,
      // The credential gateway points package tarball links back at this address.
      headers: {
        ...forwardedHeaders(req.headers, tls.gateway.host),
        [GATEWAY_BASE_HEADER]: ownUrl,
        // Its name before the rename, for a coordinator still on that build.
        [LEGACY_GATEWAY_BASE_HEADER]: ownUrl
      },
      cert: tls.cert,
      key: tls.key,
      ca: tls.ca,
      rejectUnauthorized: true,
      minVersion: 'TLSv1.3'
    },
    (answer) => {
      res.writeHead(answer.statusCode ?? 502, answerHeaders(answer.headers))
      pipeline(answer, res, () => {})
    }
  )
  upstream.on('error', () => answerUnavailable(res, 'gateway_unreachable'))
  // The agent went away: the request to the credential gateway ends too.
  res.on('close', () => {
    if (!res.writableFinished) {
      upstream.destroy()
    }
  })
  pipeline(req, upstream, () => {})
}

let running: { url: string; server: Server } | null = null

/** A fixed loopback port, so the git and npm settings a host gets at join can name it, and agents
 *  still running from before this Orca restarted find the forwarder where their env says. */
const DEFAULT_FORWARDER_PORT = 6791

function forwarderPort(): number {
  const port = Number(
    credentialGatewayEnv('ORCA_CREDENTIAL_GATEWAY_FORWARDER_PORT') ?? DEFAULT_FORWARDER_PORT
  )
  return Number.isInteger(port) && port > 0 && port < 65_536 ? port : DEFAULT_FORWARDER_PORT
}
let starting: Promise<string> | null = null

/**
 * The loopback address this host's gateway agents use: a forwarder that adds the host's client
 * certificate on the way to the coordinator's gateway (Codex cannot present one itself). Null when
 * this host has no client certificate, so the grant keeps the credential gateway's own address.
 */
export async function gatewayForwarderUrl(expectedGatewayUrl?: string): Promise<string | null> {
  const material = await readMaterial()
  if (
    !material ||
    (expectedGatewayUrl && new URL(material.gatewayUrl).href !== new URL(expectedGatewayUrl).href)
  ) {
    return null
  }
  if (running) {
    return running.url
  }
  starting ??= startForwarder().finally(() => {
    starting = null
  })
  return starting
}

/** One server for the life of this process: the material (and so a coordinator's new address) is
 *  read per request, since rebinding the fixed port while it is held cannot succeed. */
async function startForwarder(): Promise<string> {
  const port = forwarderPort()
  const url = `http://127.0.0.1:${port}`
  const server = createServer((req, res) => {
    readMaterial()
      .then((material) => {
        if (!material) {
          throw new Error('no gateway client material')
        }
        return loadTls(material)
      })
      .then(
        (tls) => forward(tls, req, res, url),
        () => answerUnavailable(res, 'gateway_certificate_unreadable')
      )
  })
  server.requestTimeout = 0
  server.on('upgrade', (_req, socket) => {
    socket.end('HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', (error: NodeJS.ErrnoException) => {
      // Fail closed: agents already running name this port, so another one would strand them.
      reject(
        error.code === 'EADDRINUSE'
          ? new Error(`The credential gateway forwarder port ${port} is in use by another process.`)
          : error
      )
    })
    // Loopback only: nothing else on the network can use this host's certificate through it.
    server.listen(port, '127.0.0.1', () => resolve())
  })
  running = { url, server }
  return url
}
