// fetch for a tool server on this machine, over Node's own sockets. Chromium's pool allows 6 per
// host, which 6 sessions' event streams fill; Node's fetch cuts a body quiet for 5 minutes (undici's
// bodyTimeout), which would end an idle event stream or a long tool call. node:http has neither limit.
import { Agent, request as httpRequest, type IncomingMessage } from 'node:http'
import { NULL_BODY_STATUSES, toWebBody } from '../../network/readable-web-body'

// Its own pool, so no environment proxy applies; idle sockets close before a server's usual 5 s.
const agent = new Agent({ keepAlive: true, timeout: 4_000 })

export async function fetchOverNodeHttp(url: string, init: RequestInit): Promise<Response> {
  const request = new Request(url, init)
  const body = request.body ? new Uint8Array(await request.arrayBuffer()) : undefined
  // The caller's signal, not request.signal: undici links those through a WeakRef, so once
  // `request` is collected an abort would no longer close an open stream.
  const signal = init.signal ?? undefined
  signal?.throwIfAborted()
  const options = {
    agent,
    method: request.method,
    // The relay drops content-encoding from the reply (fetch decoded it); this decodes nothing.
    headers: { ...Object.fromEntries(request.headers), 'accept-encoding': 'identity' },
    signal
  }
  return new Promise((resolve, reject) => {
    const send = (mayResend: boolean): void => {
      let answered = false
      let informed = false
      const outgoing = httpRequest(url, options, (response) => {
        answered = true
        // A throw here would escape through the emitter and quit main (e.g. a status over 599).
        try {
          resolve(toResponse(response, request.method))
        } catch (error) {
          outgoing.destroy()
          reject(error)
        }
      })
      // 103 Early Hints means the server has the call; the reset may follow a run already begun.
      outgoing.on('information', () => {
        informed = true
      })
      outgoing.on('error', (error) => {
        // A server may close an idle keep-alive socket just as it is reused; the body is in hand,
        // so send it once more on a new socket, as Chromium does.
        if (
          mayResend &&
          !answered &&
          !informed &&
          outgoing.reusedSocket &&
          isStaleSocketError(error)
        ) {
          send(false)
        } else {
          reject(error)
        }
      })
      outgoing.end(body)
    }
    send(true)
  })
}

function isStaleSocketError(error: Error): boolean {
  return 'code' in error && (error.code === 'ECONNRESET' || error.code === 'EPIPE')
}

function toResponse(response: IncomingMessage, method: string): Response {
  const headers = new Headers()
  for (let i = 0; i < response.rawHeaders.length; i += 2) {
    headers.append(response.rawHeaders[i], response.rawHeaders[i + 1])
  }
  const status = response.statusCode ?? 0
  const bodyless = NULL_BODY_STATUSES.has(status) || method === 'HEAD'
  if (bodyless) {
    response.resume()
  }
  return new Response(bodyless ? null : toWebBody(response), {
    headers,
    status,
    statusText: response.statusMessage
  })
}
