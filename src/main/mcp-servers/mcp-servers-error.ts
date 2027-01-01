import { botFailureEnglish, type BotFailure } from '#shared/bots/core/bot-failure-copy'
import type { McpServerTypedFailureCode } from '#shared/mcp-servers/mcp-servers'

/** An mcpServers.* refusal; the RPC answer carries `code` so a client can tell them apart. */
export class McpServersError extends Error {
  readonly data?: { botFailure: BotFailure }

  constructor(
    readonly code: McpServerTypedFailureCode,
    reason: string | BotFailure
  ) {
    super(typeof reason === 'string' ? reason : botFailureEnglish(reason))
    this.name = 'McpServersError'
    if (typeof reason !== 'string') {
      this.data = { botFailure: reason }
    }
  }
}
