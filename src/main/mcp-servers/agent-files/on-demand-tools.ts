import { isDeepStrictEqual } from 'node:util'
import type { RequestHandlerExtra } from '@modelcontextprotocol/sdk/shared/protocol.js'
import {
  ElicitResultSchema,
  ListToolsResultSchema,
  type Notification,
  type Request,
  type Result,
  type Tool
} from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { sliceAtGraphemeCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import { isPlainRecord } from '#shared/validation/plain-record'
import type { McpPeer } from '../shared-process/shared-mcp-peer'

type Extra = RequestHandlerExtra<Request, Notification>
const toolName = { type: 'string', description: 'Exact tool name on this server' } as const

export const onDemandTools: Tool[] = [
  {
    name: 'search_tools',
    description: 'Find tools on this server by name or description. Use an empty query to browse.',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string' }, offset: { type: 'integer', minimum: 0 } },
      additionalProperties: false
    }
  },
  {
    name: 'get_tool_schema',
    description: 'Get the input schema of a tool found by search_tools before calling it.',
    inputSchema: {
      type: 'object',
      properties: { name: toolName },
      required: ['name'],
      additionalProperties: false
    }
  },
  {
    name: 'call_tool',
    description: 'Run a tool on this server with the arguments specified by get_tool_schema.',
    inputSchema: {
      type: 'object',
      properties: { name: toolName, arguments: { type: 'object', additionalProperties: true } },
      required: ['name', 'arguments'],
      additionalProperties: false
    }
  }
]

const text = (message: string, isError = false): Result => ({
  content: [{ type: 'text', text: message }],
  ...(isError ? { isError } : {})
})

const PAGE_SIZE = 10
const MAX_PAGES = 100
const MAX_TOOLS = 10_000

// Read through the current connection. A server can withdraw a tool without sending list_changed.
async function catalog(peer: McpPeer, signal: AbortSignal): Promise<Map<string, Tool>> {
  const tools = new Map<string, Tool>()
  const cursors = new Set<string>()
  let cursor: string | undefined
  do {
    signal.throwIfAborted()
    const page = await peer.request(
      { method: 'tools/list', params: cursor === undefined ? {} : { cursor } },
      ListToolsResultSchema,
      { signal }
    )
    for (const tool of page.tools) {
      if (tools.has(tool.name) || tools.size >= MAX_TOOLS) {
        throw new Error('Ambiguous or oversized MCP tool list.')
      }
      const ui = tool._meta?.ui
      if (isPlainRecord(ui) && Array.isArray(ui.visibility) && !ui.visibility.includes('model')) {
        continue
      }
      tools.set(tool.name, tool)
    }
    cursor = page.nextCursor
    if (cursor !== undefined) {
      if (cursors.has(cursor) || cursors.size >= MAX_PAGES - 1) {
        throw new Error('Invalid or excessive MCP tool pagination.')
      }
      cursors.add(cursor)
    }
  } while (cursor !== undefined)
  return tools
}

function search(tools: Map<string, Tool>, query: string, offset: number): Result {
  const terms = query.trim().toLowerCase().split(/\s+/)
  const matches = [...tools.values()].filter((tool) => {
    const description = `${tool.name} ${tool.description ?? ''}`.toLowerCase()
    return terms.every((term) => description.includes(term))
  })
  const hits = matches.slice(offset, offset + PAGE_SIZE).map(({ name, description }) => ({
    name,
    description: description && sliceAtGraphemeCodeUnitLimit(description, 160)
  }))
  const next = offset + hits.length
  return text(JSON.stringify({ tools: hits, nextOffset: next < matches.length ? next : null }))
}

const operation = lazyZodSchema(() =>
  z.discriminatedUnion('name', [
    z.object({
      name: z.literal('search_tools'),
      arguments: z
        .strictObject({
          query: z.string().max(512).default(''),
          offset: z.int().nonnegative().default(0)
        })
        .prefault({})
    }),
    z.object({
      name: z.literal('get_tool_schema'),
      arguments: z.strictObject({ name: z.string().min(1) })
    }),
    z.object({
      name: z.literal('call_tool'),
      arguments: z.strictObject({
        name: z.string().min(1),
        arguments: z.record(z.string(), z.unknown())
      })
    })
  ])
)

type ToolSession = {
  upstream: McpPeer
  server: string
  mayUse: () => Promise<boolean>
  approval: 'form' | 'acp' | 'unsupported'
  catalogVersion: () => number
  dispatch: (request: Request) => Promise<Result>
}

export async function handleOnDemandTool(
  params: Request['params'],
  extra: Extra,
  session: ToolSession
): Promise<Result> {
  const { upstream, server, mayUse, approval } = session
  const parsed = operation.safeParse(params)
  if (!parsed.success) {
    return text(
      'Invalid operation or arguments. Use search_tools, get_tool_schema or call_tool.',
      true
    )
  }
  const request = parsed.data
  const unavailable = () =>
    text('The server or tool is no longer available. Check access and search again.', true)
  if (!(await mayUse())) {
    return unavailable()
  }
  const tools = await catalog(upstream, extra.signal)
  const version = session.catalogVersion()
  if (request.name === 'search_tools') {
    return search(tools, request.arguments.query, request.arguments.offset)
  }
  const tool = tools.get(request.arguments.name)
  if (!tool) {
    return unavailable()
  }
  if (request.name === 'get_tool_schema') {
    const { name, description, inputSchema, annotations } = tool
    return text(JSON.stringify({ name, description, inputSchema, annotations }))
  }
  const args = request.arguments.arguments
  try {
    const schema: Record<string, unknown> = tool.inputSchema
    const checked = z.fromJSONSchema(schema, { registry: z.registry() }).safeParse(args)
    if (!checked.success) {
      return text(
        'Arguments do not match the tool schema. Check get_tool_schema and try again.',
        true
      )
    }
  } catch {
    return text('This tool schema cannot be validated. Use direct loading for this server.', true)
  }
  if (approval === 'unsupported') {
    return text(
      'This client cannot confirm individual tools. Use direct loading for this server.',
      true
    )
  }
  // agy cancels elicitation/create. Its ACP permission request already contains the exact arguments.
  if (approval === 'form') {
    const answer = await extra.sendRequest(
      {
        method: 'elicitation/create',
        params: {
          message: `Allow ${server} to run ${JSON.stringify(tool.name)} with ${JSON.stringify(args)}?`,
          requestedSchema: {
            type: 'object',
            properties: { allow: { type: 'boolean', title: 'Allow this call' } },
            required: ['allow']
          }
        }
      },
      ElicitResultSchema,
      { signal: extra.signal }
    )
    if (answer.action !== 'accept' || answer.content?.allow !== true) {
      return text('Tool call declined.', true)
    }
    const current = (await catalog(upstream, extra.signal)).get(tool.name)
    if (!isDeepStrictEqual(current, tool)) {
      return unavailable()
    }
  }
  if (!(await mayUse()) || version !== session.catalogVersion()) {
    return unavailable()
  }
  extra.signal.throwIfAborted()
  return session.dispatch({
    method: 'tools/call',
    params: { ...params, name: tool.name, arguments: args }
  })
}
