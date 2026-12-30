import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { OrcaRpcClientError, type OrcaRpcClient } from './orca-client'
import { ORCA_MCP_TOOLS, type McpToolDefinition } from './tools'

const MAX_HTTP_BODY_BYTES = 256 * 1024

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function toToolDescriptor(tool: McpToolDefinition) {
  const schema = z.toJSONSchema(tool.schema, { io: 'input', target: 'draft-7' })
  return {
    name: tool.name,
    description: tool.description,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: z.toJSONSchema on z.strictObject always produces a JSON Schema object with type: 'object'.
    inputSchema: schema as { type: 'object' },
    annotations: {
      readOnlyHint: Boolean(tool.readOnly),
      destructiveHint: Boolean(tool.destructive)
    }
  }
}

export function createOrcaMcpServer(client: OrcaRpcClient): Server {
  const toolByName = new Map(ORCA_MCP_TOOLS.map((tool) => [tool.name, tool]))
  const descriptors = ORCA_MCP_TOOLS.map(toToolDescriptor)

  const server = new Server({ name: 'orca-mcp', version: '0.1.0' }, { capabilities: { tools: {} } })

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: descriptors
  }))

  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const tool = toolByName.get(request.params.name)
    if (!tool) {
      return {
        isError: true,
        content: [{ type: 'text' as const, text: `Unknown tool: ${request.params.name}` }]
      }
    }
    const parsed = tool.schema.safeParse(request.params.arguments ?? {})
    if (!parsed.success) {
      return {
        isError: true,
        content: [
          {
            type: 'text' as const,
            text: `Invalid arguments for ${tool.name}: ${parsed.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ')}`
          }
        ]
      }
    }
    try {
      const inputRecord = isPlainRecord(parsed.data) ? parsed.data : {}
      const result = await tool.run(client, inputRecord, extra.signal)
      return {
        structuredContent: isPlainRecord(result) ? result : { result },
        content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }]
      }
    } catch (error) {
      const code = error instanceof OrcaRpcClientError ? error.code : 'tool_error'
      const message = error instanceof Error ? error.message : String(error)
      return {
        isError: true,
        structuredContent: { code, message },
        content: [{ type: 'text' as const, text: `${code}: ${message}` }]
      }
    }
  })

  return server
}

export async function serveStdio(client: OrcaRpcClient): Promise<void> {
  const server = createOrcaMcpServer(client)
  const transport = new StdioServerTransport()
  await server.connect(transport)
}

function isAllowedLoopbackHost(hostHeader: string | undefined, port: number): boolean {
  if (!hostHeader) {
    return false
  }
  const normalized = hostHeader.trim().toLowerCase()
  return (
    normalized === `127.0.0.1:${port}` ||
    normalized === `localhost:${port}` ||
    normalized === `[::1]:${port}`
  )
}

function isAllowedOrigin(originHeader: string | undefined): boolean {
  if (!originHeader) {
    return true
  }
  try {
    const parsed = new URL(originHeader)
    const host = parsed.hostname.toLowerCase()
    return host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1'
  } catch {
    return false
  }
}

async function readBoundedJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    bytes += buf.length
    if (bytes > MAX_HTTP_BODY_BYTES) {
      throw new Error('payload_too_large')
    }
    chunks.push(buf)
  }
  const raw = Buffer.concat(chunks).toString('utf-8').trim()
  return raw ? JSON.parse(raw) : undefined
}

export async function serveLoopbackHttp(
  client: OrcaRpcClient,
  options: { port: number }
): Promise<{ close: () => Promise<void>; port: number; url: string }> {
  let boundPort = options.port
  const httpServer = createServer(
    { requestTimeout: 30_000, headersTimeout: 10_000 },
    async (req: IncomingMessage, res: ServerResponse) => {
      try {
        if (!isAllowedLoopbackHost(req.headers.host, boundPort)) {
          res.writeHead(403)
          res.end('Forbidden host')
          return
        }
        if (!isAllowedOrigin(req.headers.origin)) {
          res.writeHead(403)
          res.end('Forbidden origin')
          return
        }
        const url = new URL(req.url ?? '/', `http://127.0.0.1:${boundPort}`)
        if (url.pathname !== '/mcp') {
          res.writeHead(404)
          res.end('Not found')
          return
        }
        if (req.method !== 'POST') {
          res.writeHead(405, { Allow: 'POST' })
          res.end('Method not allowed')
          return
        }
        let body: unknown
        try {
          body = await readBoundedJsonBody(req)
        } catch (error) {
          const tooLarge = error instanceof Error && error.message === 'payload_too_large'
          res.writeHead(tooLarge ? 413 : 400)
          res.end(tooLarge ? 'Payload too large' : 'Invalid JSON')
          return
        }
        const mcpServer = createOrcaMcpServer(client)
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
          enableJsonResponse: true
        })
        res.once('close', () => {
          void mcpServer.close().catch(() => {})
        })
        await mcpServer.connect(transport)
        await transport.handleRequest(req, res, body)
      } catch (error) {
        console.error('[orca-mcp] HTTP request failed:', error)
        if (!res.headersSent) {
          res.writeHead(500)
          res.end('Internal server error')
        }
      }
    }
  )
  httpServer.maxConnections = 64

  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject)
    httpServer.listen(options.port, '127.0.0.1', () => {
      const address = httpServer.address()
      if (address && typeof address === 'object') {
        boundPort = address.port
      }
      resolve()
    })
  })

  return {
    port: boundPort,
    url: `http://127.0.0.1:${boundPort}/mcp`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        httpServer.close((err) => (err ? reject(err) : resolve()))
      })
  }
}
