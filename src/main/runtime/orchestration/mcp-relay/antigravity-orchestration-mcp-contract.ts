// Shared contract and role-scoped tool schemas for Antigravity's loopback orchestration MCP relay.
import { createHash } from 'node:crypto'
import type { McpServerHttp } from '../../../acp/generated/acp-protocol.generated'

export type AntigravityOrchestrationMcpRole = 'worker' | 'bot'

export type AntigravityActiveWorkerDispatch = {
  dispatchId: string
  taskId: string
}

export type AntigravityOrchestrationMcpGrant = {
  server: McpServerHttp & { type: 'http' }
  serverName: string
  role: AntigravityOrchestrationMcpRole
  release: () => void
}

export type AntigravityMcpToolDefinition = {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  annotations?: { readOnlyHint?: boolean }
}

export const ANTIGRAVITY_ORCHESTRATION_MCP_PATH = '/mcp'

export const ANTIGRAVITY_WORKER_MCP_TOOLS: ReadonlySet<string> = new Set([
  'orca_worker_ask',
  'orca_worker_escalate',
  'orca_worker_done',
  'orca_worker_progress',
  'orca_worker_reply',
  'orca_worker_check',
  'orca_worker_brief'
])

export const ANTIGRAVITY_BOT_MCP_TOOLS: ReadonlySet<string> = new Set([
  'orca_bot_send_message',
  'orca_bot_reply_message',
  'orca_bot_check_messages'
])

export const ALLOWED_BOT_SEND_TYPES: ReadonlySet<string> = new Set([
  'status',
  'question',
  'handoff'
])

export const FORBIDDEN_BOT_SEND_KEYS: readonly string[] = [
  'on',
  'onClient',
  'on-client',
  'files',
  'file',
  'bodyFile',
  'body-file',
  'noteFile',
  'note-file',
  'interrupt',
  'payload',
  'from'
]

export const FORBIDDEN_BOT_REPLY_KEYS: readonly string[] = [
  'on',
  'file',
  'files',
  'bodyFile',
  'body-file',
  'from'
]

const ORCA_SESSION_ADDRESS_RE =
  /^orca_session_id:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DISPATCH_ADDRESS_RE = /^dispatch:[A-Za-z0-9._-]+$/
const BOT_ADDRESS_RE = /^bot:[^\r\n\0]+$/

/** Deterministic session-scoped MCP server name so concurrent sessions never collide. */
export function antigravityOrchestrationMcpServerName(sessionId: string): string {
  const hash = createHash('sha256').update(sessionId).digest('hex').slice(0, 8)
  return `orca_orchestration_${hash}`
}

/** Local bot, chat session, or dispatch address only; excludes @groups and blank suffixes. */
export function isValidBotSendRecipient(to: string): boolean {
  if (typeof to !== 'string') {
    return false
  }
  const trimmed = to.trim()
  if (!trimmed || trimmed !== to || trimmed.startsWith('@')) {
    return false
  }
  if (BOT_ADDRESS_RE.test(trimmed)) {
    return trimmed.slice(4).trim().length > 0
  }
  return ORCA_SESSION_ADDRESS_RE.test(trimmed) || DISPATCH_ADDRESS_RE.test(trimmed)
}

const STRING_PROP = (description: string) => ({ type: 'string', description })
const BOOL_PROP = (description: string) => ({ type: 'boolean', description })
const READ_ONLY = { readOnlyHint: true as const }
const CONSUMING = { readOnlyHint: false as const }

const WORKER_TOOL_DEFINITIONS: readonly AntigravityMcpToolDefinition[] = [
  {
    name: 'orca_worker_ask',
    description:
      'Ask your coordinator a question for your assigned dispatch, or resume waiting for an answer. Never use local ask_question prompts for coordinator questions.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['dispatchId'],
      properties: {
        dispatchId: STRING_PROP('Your assigned dispatch ID.'),
        question: STRING_PROP('Question text for the coordinator (omit when using resume).'),
        resume: STRING_PROP('Existing question message ID to resume waiting on.'),
        options: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional choices when creating a new question.'
        },
        wait: BOOL_PROP('Wait for the answer instead of returning immediately (default false).'),
        timeoutMs: { type: 'number', description: 'Optional wait timeout in milliseconds.' }
      }
    }
  },
  {
    name: 'orca_worker_escalate',
    description:
      'Report a blocker to your coordinator for your assigned dispatch when you cannot continue without action.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['dispatchId', 'taskId', 'subject', 'body'],
      properties: {
        dispatchId: STRING_PROP('Your assigned dispatch ID.'),
        taskId: STRING_PROP('Your assigned task ID.'),
        subject: STRING_PROP('Short blocker summary.'),
        body: STRING_PROP('Detailed blocker explanation (multiline text allowed).'),
        threadId: STRING_PROP('Optional thread ID.'),
        priority: {
          type: 'string',
          enum: ['normal', 'high', 'urgent'],
          description: 'Optional message priority.'
        },
        retryRequest: STRING_PROP('Optional idempotency key for safe retry.')
      }
    }
  },
  {
    name: 'orca_worker_done',
    description:
      'Finish your assigned dispatch exactly once with a concise three-sentence summary (what you did, what you found, what remains).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['dispatchId', 'taskId', 'subject', 'body', 'outcome'],
      properties: {
        dispatchId: STRING_PROP('Your assigned dispatch ID.'),
        taskId: STRING_PROP('Your assigned task ID.'),
        subject: STRING_PROP('Short completion status.'),
        body: STRING_PROP('Three-sentence summary (multiline text allowed).'),
        outcome: {
          type: 'string',
          enum: ['succeeded', 'failed'],
          description: 'Use succeeded for finished work even if tests found bugs.'
        },
        filesModified: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of modified file paths.'
        },
        reportPath: STRING_PROP('Optional path to a longer report file.'),
        retryRequest: STRING_PROP('Optional idempotency key for safe retry.')
      }
    }
  },
  {
    name: 'orca_worker_progress',
    description:
      'Record a passive progress note for your assigned task without waking coordinator.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['dispatchId', 'note'],
      properties: {
        dispatchId: STRING_PROP('Your assigned dispatch ID.'),
        note: STRING_PROP('Short progress note (up to 500 characters).'),
        retryRequest: STRING_PROP('Optional idempotency key for safe retry.')
      }
    }
  },
  {
    name: 'orca_worker_reply',
    description: 'Reply to an incoming orchestration message (for example a helper question).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['id', 'body'],
      properties: {
        id: STRING_PROP('Message ID to reply to.'),
        body: STRING_PROP('Reply text (multiline text allowed).'),
        retryRequest: STRING_PROP('Optional idempotency key for safe retry.')
      }
    }
  },
  {
    name: 'orca_worker_check',
    description:
      'Read messages addressed to this worker session or its assigned dispatch. Default or unread: true marks unread messages read; set peek: true to inspect without consuming.',
    annotations: CONSUMING,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        dispatchId: STRING_PROP('Optional assigned dispatch ID to check.'),
        unread: BOOL_PROP('Return and mark unread messages read.'),
        peek: BOOL_PROP('Return unread messages without marking them read.'),
        types: STRING_PROP('Optional comma-separated message types filter.')
      }
    }
  },
  {
    name: 'orca_worker_brief',
    description: 'Read the full dispatch brief for your assigned dispatch.',
    annotations: READ_ONLY,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['dispatchId'],
      properties: {
        dispatchId: STRING_PROP('Your assigned dispatch ID.')
      }
    }
  }
]

const BOT_TOOL_DEFINITIONS: readonly AntigravityMcpToolDefinition[] = [
  {
    name: 'orca_bot_send_message',
    description:
      'Send a routine local Orca message (status, question, or handoff) to a bot, Orca session, or dispatch.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['to', 'subject', 'body'],
      properties: {
        to: STRING_PROP('Local recipient: bot:<name>, orca_session_id:<uuid>, or dispatch:<id>.'),
        subject: STRING_PROP('Short message subject.'),
        body: STRING_PROP('Message text (multiline text allowed).'),
        type: {
          type: 'string',
          enum: ['status', 'question', 'handoff'],
          description: 'Message type (default status).'
        },
        item: {
          oneOf: [{ type: 'string' }, { type: 'number' }],
          description: 'Optional bot item number.'
        },
        chat: STRING_PROP('Optional target chat ID or new for bot recipients.'),
        threadId: STRING_PROP('Optional thread ID.'),
        priority: {
          type: 'string',
          enum: ['normal', 'high', 'urgent'],
          description: 'Optional message priority.'
        },
        retryRequest: STRING_PROP('Optional idempotency key for safe retry.')
      }
    }
  },
  {
    name: 'orca_bot_reply_message',
    description: 'Reply to an incoming local Orca message by message ID.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['id', 'body'],
      properties: {
        id: STRING_PROP('Message ID to reply to.'),
        body: STRING_PROP('Reply text (multiline text allowed).'),
        retryRequest: STRING_PROP('Optional idempotency key for safe retry.')
      }
    }
  },
  {
    name: 'orca_bot_check_messages',
    description:
      'Check local Orca messages addressed to this bot chat session. Default or unread: true marks unread messages read; set peek: true to inspect without consuming.',
    annotations: CONSUMING,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        unread: BOOL_PROP('Return and mark unread messages read.'),
        peek: BOOL_PROP('Return unread messages without marking them read.'),
        types: STRING_PROP('Optional comma-separated message types filter.')
      }
    }
  }
]

export function antigravityOrchestrationMcpToolDefinitions(
  role: AntigravityOrchestrationMcpRole
): readonly AntigravityMcpToolDefinition[] {
  return role === 'worker' ? WORKER_TOOL_DEFINITIONS : BOT_TOOL_DEFINITIONS
}
