import { createHmac, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer, type ServerOptions } from 'node:https'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { GrokIntake } from '../../../shared/bots/grok-intake'

const MAX_BODY_BYTES = 1024 * 1024
const TIMESTAMP_TOLERANCE_SECONDS = 300
const GROK_INTAKE_PATH = '/webhooks/grok'

function keyFromSecret(secret: string): Buffer {
  const encoded = secret.trim().replace(/^whsec_/, '')
  const key = Buffer.from(encoded, 'base64')
  if (key.length === 0 || key.toString('base64') !== encoded) {
    throw new Error('Invalid Standard Webhooks signing secret')
  }
  return key
}

function hasValidSignature(request: IncomingMessage, body: Buffer, key: Buffer): boolean {
  const id = request.headers['webhook-id']
  const timestamp = request.headers['webhook-timestamp']
  const signatures = request.headers['webhook-signature']
  if (
    typeof id !== 'string' ||
    !/^[^.,\s]+$/.test(id) ||
    typeof timestamp !== 'string' ||
    !/^\d+$/.test(timestamp) ||
    Math.abs(Date.now() / 1000 - Number(timestamp)) > TIMESTAMP_TOLERANCE_SECONDS ||
    typeof signatures !== 'string'
  ) {
    return false
  }
  const expected = createHmac('sha256', key).update(`${id}.${timestamp}.`).update(body).digest()
  return signatures.split(' ').some((signature) => {
    if (!/^v1,[A-Za-z0-9+/]{43}=$/.test(signature)) {
      return false
    }
    const actual = Buffer.from(signature.slice(3), 'base64')
    return timingSafeEqual(actual, expected)
  })
}

function respond(response: ServerResponse, status: number): void {
  response.writeHead(status, { 'cache-control': 'no-store' }).end()
}

async function handle(
  request: IncomingMessage,
  response: ServerResponse,
  key: Buffer,
  accept: GrokIntake['accept'],
  isFenced: () => boolean
): Promise<void> {
  if (request.url !== GROK_INTAKE_PATH) {
    respond(response, 404)
    return
  }
  if (request.method !== 'POST') {
    response.setHeader('Allow', 'POST')
    respond(response, 405)
    return
  }
  if (
    request.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json'
  ) {
    respond(response, 415)
    return
  }

  const chunks: Buffer[] = []
  let length = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    length += chunk.length
    if (length > MAX_BODY_BYTES) {
      response.setHeader('Connection', 'close')
      respond(response, 413)
      return
    }
    chunks.push(chunk)
  }
  const body = Buffer.concat(chunks, length)
  if (!hasValidSignature(request, body, key)) {
    respond(response, 401)
    return
  }

  let payload: unknown
  try {
    payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body))
  } catch {
    respond(response, 400)
    return
  }
  if (isFenced()) {
    respond(response, 503)
    return
  }
  respond(response, (await accept(payload)) ? 200 : 400)
}

export function createGrokHttpsServer(
  tls: ServerOptions,
  secret: string,
  accept: GrokIntake['accept'],
  isFenced: () => boolean
) {
  const key = keyFromSecret(secret)
  return createServer(
    { ...tls, minVersion: 'TLSv1.2', requestTimeout: 15_000 },
    (request, response) => {
      void handle(request, response, key, accept, isFenced).catch(() => {
        if (!response.headersSent && !response.destroyed) {
          respond(response, 503)
        }
      })
    }
  )
}

export function startGrokIntake(
  accept: GrokIntake['accept'],
  isFenced: () => boolean,
  env: NodeJS.ProcessEnv = process.env
): () => void {
  const {
    ORCA_GROK_HTTPS_PORT,
    ORCA_GROK_HTTPS_HOST,
    ORCA_GROK_TLS_CERT_FILE,
    ORCA_GROK_TLS_KEY_FILE,
    ORCA_GROK_WEBHOOK_SECRET_FILE
  } = env
  if (!ORCA_GROK_HTTPS_PORT) {
    return () => {}
  }

  const port = Number(ORCA_GROK_HTTPS_PORT)
  if (
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    !ORCA_GROK_TLS_CERT_FILE ||
    !ORCA_GROK_TLS_KEY_FILE ||
    !ORCA_GROK_WEBHOOK_SECRET_FILE
  ) {
    console.warn('[Grok webhook] Invalid HTTPS port or missing TLS/signing file configuration')
    return () => {}
  }

  let stopped = false
  let server: ReturnType<typeof createGrokHttpsServer> | undefined
  const reportStartupFailure = () => console.warn('[Grok webhook] HTTPS listener could not start')
  void Promise.all([
    readFile(ORCA_GROK_TLS_CERT_FILE),
    readFile(ORCA_GROK_TLS_KEY_FILE),
    readFile(ORCA_GROK_WEBHOOK_SECRET_FILE, 'utf8')
  ])
    .then(([cert, key, secret]) => {
      if (stopped || isFenced()) {
        return
      }
      server = createGrokHttpsServer({ cert, key }, secret, accept, () => stopped || isFenced())
      server.on('error', reportStartupFailure)
      server.listen(port, ORCA_GROK_HTTPS_HOST || '127.0.0.1')
    })
    .catch(reportStartupFailure)

  return () => {
    stopped = true
    server?.close()
    server?.closeAllConnections()
  }
}
