import type { IncomingMessage, ServerResponse } from 'node:http'
import { AgentCard } from '@a2a-js/sdk'
import { VersionNotSupportedError } from '@a2a-js/sdk/errors'
import { JsonRpcTransportHandler, ServerCallContext } from '@a2a-js/sdk/server'
import type { BotA2aHandler } from './bot-a2a-handler'

const MAX_BODY = 64 * 1024

function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  })
  response.end(JSON.stringify(body))
}

export function botA2aHttp(service: BotA2aHandler, nameOf: (botId: string) => string | undefined) {
  return (request: IncomingMessage, response: ServerResponse): false | Promise<void> => {
    if (!request.url?.startsWith('/a2a/')) {
      return false
    }
    const match = /^\/a2a\/([a-zA-Z0-9-]+)(\/\.well-known\/agent-card\.json)?$/.exec(request.url)
    const botId = match?.[1]
    const publication = botId && service.store.publication(botId)
    const name = botId && nameOf(botId)
    if (!publication || !name || !service.isAvailable(publication.botId)) {
      json(response, 404, { error: 'Agent is unavailable' })
      return Promise.resolve()
    }
    if (match?.[2] && request.method === 'GET') {
      const card = service.agentCard(publication, name)
      // The SDK omits empty repeated fields, but skills is REQUIRED even when empty.
      json(
        response,
        200,
        Object.assign({}, AgentCard.toJSON(card), card.skills.length ? {} : { skills: [] })
      )
      return Promise.resolve()
    }
    if (match?.[2] || request.method !== 'POST') {
      json(response, 405, { error: 'Method not allowed' })
      return Promise.resolve()
    }
    const token = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(request.headers.authorization ?? '')?.[1]
    const auth = token && service.store.authenticate(publication.botId, token)
    if (!auth) {
      response.setHeader('WWW-Authenticate', 'Bearer')
      json(response, 401, { error: 'Authentication required' })
      return Promise.resolve()
    }
    if (
      request.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json'
    ) {
      json(response, 415, { error: 'application/json is required' })
      return Promise.resolve()
    }
    return (async () => {
      const chunks: Buffer[] = []
      let bytes = 0
      request.setTimeout(10_000, () => request.destroy())
      for await (const chunk of request) {
        bytes += chunk.length
        if (bytes > MAX_BODY) {
          json(response, 413, { error: 'Request too large' })
          return
        }
        chunks.push(chunk)
      }
      request.setTimeout(0)
      const body = Buffer.concat(chunks).toString('utf8')
      let requestId: string | number | null = null
      try {
        const parsed = JSON.parse(body)
        if (typeof parsed?.id === 'string' || typeof parsed?.id === 'number') {
          requestId = parsed.id
        }
      } catch {
        /* The SDK returns the parse error. */
      }
      const failure = (error: unknown) =>
        json(response, 200, {
          jsonrpc: '2.0',
          id: requestId,
          error: JsonRpcTransportHandler.mapToJSONRPCError(error)
        })
      if (request.headers['a2a-version'] !== '1.0') {
        failure(new VersionNotSupportedError())
        return
      }
      const transport = new JsonRpcTransportHandler(
        service.handler(publication, auth.clientId, name)
      )
      const result = await transport.handle(
        body,
        new ServerCallContext({
          requestedVersion: '1.0',
          user: { isAuthenticated: true, userName: auth.clientId }
        })
      )
      if (Symbol.asyncIterator in result) {
        try {
          for await (const entry of result) {
            json(response, 200, entry)
            break
          }
        } catch (error) {
          failure(error)
        }
      } else {
        json(response, 200, result)
      }
    })().catch(() => {
      if (!response.headersSent && !response.destroyed) {
        json(response, 500, { error: 'Agent request failed' })
      } else {
        response.destroy()
      }
    })
  }
}
