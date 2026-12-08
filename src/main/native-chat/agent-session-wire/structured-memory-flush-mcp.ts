import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { Server as McpServer } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { readRequestBody } from '../../../shared/agent-hook-listener/request-body'
import type { StructuredMemoryFlushPlan } from './structured-agent-session-memory-flush'

/** Only the captured preservation plan is reachable, not the source session's ordinary tools. */
export class StructuredMemoryFlushMcp {
  readonly token = randomBytes(32).toString('hex')
  private readonly server: Server
  private readonly peers = new Set<McpServer>()
  private closing?: Promise<void>
  private stopped = false
  private url = ''

  private constructor(private readonly plan: StructuredMemoryFlushPlan) {
    this.server = createServer((request, response) => {
      const actual = Buffer.from(request.headers.authorization ?? '')
      const expected = Buffer.from(`Bearer ${this.token}`)
      if (
        this.stopped ||
        request.headers.origin !== undefined ||
        request.url !== '/mcp' ||
        actual.length !== expected.length ||
        !timingSafeEqual(actual, expected)
      ) {
        response.writeHead(403).end()
        request.resume()
        return
      }
      if (request.method !== 'POST') {
        response.writeHead(405).end()
        return
      }
      const peer = new McpServer(
        { name: 'orca_knowledge_flush', version: '1' },
        { capabilities: { tools: {} } }
      )
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true
      })
      this.peers.add(peer)
      response.once('close', () => {
        this.peers.delete(peer)
        void peer.close().catch(() => {})
      })
      peer.setRequestHandler(ListToolsRequestSchema, async () => ({
        tools: this.plan.tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          inputSchema: z.toJSONSchema(z.object(tool.schema), { target: 'draft-7' })
        }))
      }))
      peer.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
        await this.verify()
        const tool = this.plan.tools.find((entry) => entry.name === params.name)
        if (!tool) {
          throw new Error('Memory preservation tool is not allowed')
        }
        const value = await tool.invoke(params.arguments ?? {})
        await this.verify()
        return { content: [{ type: 'text', text: JSON.stringify(value) }] }
      })
      void readRequestBody(request)
        .then(async (body) => {
          await peer.connect(transport)
          await transport.handleRequest(request, response, body)
        })
        .catch(() => {
          if (!response.headersSent && !response.destroyed) {
            response.writeHead(409).end()
          } else {
            response.end()
          }
        })
    })
    this.server.requestTimeout = 10_000
    this.server.headersTimeout = 10_000
  }

  static async open(plan: StructuredMemoryFlushPlan): Promise<StructuredMemoryFlushMcp> {
    const bridge = new StructuredMemoryFlushMcp(plan)
    await new Promise<void>((resolve, reject) => {
      bridge.server.once('error', reject)
      bridge.server.listen(0, '127.0.0.1', () => {
        bridge.server.off('error', reject)
        resolve()
      })
    })
    const address = bridge.server.address()
    if (!address || typeof address === 'string') {
      throw new Error('Memory preservation has no local endpoint')
    }
    bridge.url = `http://127.0.0.1:${address.port}/mcp`
    bridge.server.unref()
    return bridge
  }

  get configuration() {
    return { url: this.url, http_headers: { Authorization: `Bearer ${this.token}` }, enabled: true }
  }

  close(): Promise<void> {
    this.closing ??= this.closeAll()
    return this.closing
  }

  private async verify(): Promise<void> {
    if (this.stopped) {
      throw new Error('Memory preservation is closed')
    }
    await this.plan.revalidate()
    if (this.stopped) {
      throw new Error('Memory preservation is closed')
    }
  }

  private async closeAll(): Promise<void> {
    this.stopped = true
    const closed = new Promise<void>((resolve, reject) =>
      this.server.close((error) => (error ? reject(error) : resolve()))
    )
    this.server.closeAllConnections()
    await Promise.all([...this.peers].map((peer) => peer.close()))
    await closed
  }
}
