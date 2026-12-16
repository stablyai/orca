// What a chat's MCP Apps told its agent since the last turn: the next turn carries it once, after which it is in the agent's history.

import { randomUUID } from 'node:crypto'
import type { McpAppContextInspection } from '../../../shared/rpc-contract/structured-agent-session/structured-agent-session-mcp-app-params'

const MAX_APPS = 8
export const MCP_APP_MODEL_CONTEXT_MAX_BYTES = 16 * 1024

export type McpAppModelContextUpdate = {
  itemId: string
  viewId?: string
  server: string
  tool: string
  text: string
}

class McpAppModelContext {
  private readonly latest = new Map<
    string,
    { id: string; raw: string; quoted: string; writers: number }
  >()

  inspect(key: string, removeIf?: string): McpAppContextInspection {
    const entry = this.latest.get(key)
    if (removeIf !== undefined) {
      if (!entry || entry.id !== removeIf || entry.writers > 0) {
        return 'not-removed'
      }
      this.latest.delete(key)
      return null
    }
    return entry ? { id: entry.id, text: entry.raw, inFlight: entry.writers > 0 } : null
  }

  /** Replaces this app's context; empty text clears it. */
  set({ itemId, viewId, server, tool, text }: McpAppModelContextUpdate): void {
    const key = JSON.stringify([itemId, viewId])
    this.latest.delete(key)
    if (text.trim() === '') {
      return
    }
    // The row id needs no escaping; server and tool names are free text, so they stay out of the tag.
    const id = itemId.replace(/[^\w.:-]/g, '_')
    const body = text.replaceAll('</mcp-app-context', '<\\/mcp-app-context')
    this.latest.set(key, {
      id: randomUUID(),
      writers: 0,
      raw: text,
      quoted: `<mcp-app-context id="${id}">\nThe ${server} app (${tool}) in this chat reports:\n${body}\n</mcp-app-context>`
    })
    for (const oldest of this.latest.keys()) {
      if (this.latest.size <= MAX_APPS) {
        break
      }
      this.latest.delete(oldest)
    }
  }

  empty(): boolean {
    return this.latest.size === 0
  }

  /** `delivered` clears what was read, not what an app set since. */
  reserve(): McpAppModelContextSend | null {
    if (this.latest.size === 0) {
      return null
    }
    const read = new Map(this.latest)
    for (const entry of read.values()) {
      entry.writers++
    }
    return {
      text: [...read.values()].map((entry) => entry.quoted).join('\n\n'),
      [Symbol.dispose]: () => {
        for (const entry of read.values()) {
          entry.writers--
        }
      },
      delivered: () => {
        for (const [itemId, text] of read) {
          if (this.latest.get(itemId) === text) {
            this.latest.delete(itemId)
          }
        }
      }
    }
  }
}

export type McpAppModelContextSend = Disposable & { text: string; delivered: () => void }

// Kept per chat on its host, so a turn that starts its agent again still carries it.
const contexts = new Map<string, McpAppModelContext>()

// Chats whose apps spoke but that never sent again; the least recent is let go past this.
const MAX_CHATS = 64

export function setMcpAppModelContext(sessionId: string, update: McpAppModelContextUpdate): void {
  const context = contexts.get(sessionId) ?? new McpAppModelContext()
  context.set(update)
  contexts.delete(sessionId)
  if (context.empty()) {
    return
  }
  contexts.set(sessionId, context)
  for (const oldest of contexts.keys()) {
    if (contexts.size <= MAX_CHATS) {
      break
    }
    contexts.delete(oldest)
  }
}

export function inspectMcpAppModelContext(
  sessionId: string,
  itemId: string,
  removeIf?: string,
  viewId?: string
): McpAppContextInspection {
  const context = contexts.get(sessionId)
  const text = context
    ? context.inspect(JSON.stringify([itemId, viewId]), removeIf)
    : removeIf === undefined
      ? null
      : 'not-removed'
  if (context?.empty()) {
    contexts.delete(sessionId)
  }
  return text
}
export function dropMcpAppModelContext(sessionId: string): void {
  contexts.delete(sessionId)
}

/** The chat's pending app context, kept until the turn that carries it reaches the agent's
 *  history, so a send that is retried before any write still carries it. */
export function reserveMcpAppModelContext(
  sessionId: string | undefined
): McpAppModelContextSend | null {
  const context = sessionId === undefined ? undefined : contexts.get(sessionId)
  const send = context?.reserve()
  return send && sessionId !== undefined && context
    ? {
        ...send,
        delivered: () => {
          send.delivered()
          if (context.empty() && contexts.get(sessionId) === context) {
            contexts.delete(sessionId)
          }
        }
      }
    : null
}
