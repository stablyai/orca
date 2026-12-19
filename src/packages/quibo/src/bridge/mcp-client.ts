import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { z } from 'zod'
import type { McpEndpoint } from '../hub/schema'
import { isAgentAddress } from './agent-address'

// The engine's own ceiling for `check`.
export const MAX_WAIT_SECONDS = 600
const REQUEST_TIMEOUT_MS = 30_000

const messageSchema = z.looseObject({
  id: z.string(),
  sender: z.string(),
  recipient: z.string(),
  ticket: z.string(),
  text: z.string(),
  urgent: z.boolean(),
  created_at: z.string(),
  read_at: z.string().nullish(),
  reply_to: z.string().nullish()
})

const toolResultSchema = z.object({
  content: z.array(z.looseObject({ type: z.string(), text: z.string().optional() })),
  isError: z.boolean().optional()
})

export type FactoryMessage = z.infer<typeof messageSchema>

export class McpToolError extends Error {
  constructor(
    readonly tool: string,
    message: string
  ) {
    super(message)
    this.name = 'McpToolError'
  }
}

export type MessagesClient = {
  sendMessage(message: { to: string; text: string; ticket?: string }): Promise<{ id: string }>
  checkInbox(): Promise<FactoryMessage[]>
  /** `check --wait`: resolves when a message arrives or the seconds pass. */
  check(waitSeconds: number, signal?: AbortSignal): Promise<FactoryMessage[]>
  ack(id: string): Promise<void>
  reply(id: string, text: string): Promise<{ id: string }>
  close(): Promise<void>
}

export async function connectMessagesClient(
  endpoint: McpEndpoint,
  options: { cwd?: string } = {}
): Promise<MessagesClient> {
  const client = new Client({ name: 'quibo', version: '0.0.0' })
  await client.connect(
    endpoint.transport === 'http'
      ? new StreamableHTTPClientTransport(new URL(endpoint.url))
      : new StdioClientTransport({
          command: endpoint.command,
          args: endpoint.args,
          // The SDK passes only a safe base environment, so anything the server needs (agent name, …) comes from the hub config.
          env: endpoint.env,
          cwd: options.cwd
        })
  )

  async function call(
    tool: string,
    args: Record<string, unknown>,
    timeout = REQUEST_TIMEOUT_MS,
    signal?: AbortSignal
  ): Promise<string> {
    const result = toolResultSchema.parse(
      await client.callTool({ name: tool, arguments: args }, undefined, { timeout, signal })
    )
    const text = result.content.map((part) => part.text ?? '').join('')
    if (result.isError) {
      throw new McpToolError(tool, text || 'tool failed')
    }
    return text
  }

  function storedId(tool: string, text: string): { id: string } {
    const id = /^stored (\S+)$/.exec(text)?.[1]
    if (!id) {
      throw new McpToolError(tool, `unexpected answer: ${text}`)
    }
    return { id }
  }

  function rows(tool: string, text: string): FactoryMessage[] {
    try {
      return z.array(messageSchema).parse(JSON.parse(text))
    } catch {
      throw new McpToolError(tool, 'unexpected answer: not a list of messages')
    }
  }

  return {
    async sendMessage(message) {
      if (!isAgentAddress(message.to)) {
        throw new McpToolError('send_message', 'Recipient is not an agent name, such as architect')
      }
      return storedId('send_message', await call('send_message', message))
    },
    async checkInbox() {
      return rows('check_inbox', await call('check_inbox', {}))
    },
    async check(waitSeconds, signal) {
      const seconds = Math.min(Math.max(Math.trunc(waitSeconds) || 0, 0), MAX_WAIT_SECONDS)
      // The request has to outlive the server-side wait.
      const timeout = seconds * 1000 + REQUEST_TIMEOUT_MS
      return rows('check', await call('check', { wait_seconds: seconds }, timeout, signal))
    },
    async ack(id) {
      await call('ack', { id })
    },
    async reply(id, text) {
      return storedId('reply', await call('reply', { id, text }))
    },
    close: () => client.close()
  }
}
