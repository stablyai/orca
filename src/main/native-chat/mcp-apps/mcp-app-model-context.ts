// What a chat's MCP Apps told its agent since the last turn: the next turn carries it once, after which it is in the agent's history.

import {
  journalMcpApp,
  mcpAppLegacyRow,
  type AgentJournalMcpApp
} from '../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { JournalEpochCommit } from '../agent-session-journal/context-epochs/journal-epoch-replacements'
import {
  hasMcpAppActions,
  invalidateMcpAppActions,
  pauseMcpAppActions
} from './mcp-app-action-guard'
import { randomUUID } from 'node:crypto'
import type { McpAppContextInspection } from '../../../shared/rpc-contract/structured-agent-session/structured-agent-session-mcp-app-params'

const MAX_APPS = 8
export const MCP_APP_MODEL_CONTEXT_MAX_BYTES = 16 * 1024

export type McpAppModelContextUpdate = {
  itemId: string
  legacyRow?: string
  capture?: AgentJournalMcpApp & { sequence: number }
  server: string
  tool: string
  text: string
}

function makeRoom<T>(
  entries: Map<string, T>,
  limit: number,
  evictable: (value: T) => boolean
): void {
  if (entries.size < limit) {
    return
  }
  for (const [key, entry] of entries) {
    if (evictable(entry)) {
      entries.delete(key)
      return
    }
  }
  throw new Error('App context is full. Try again after the pending send.')
}

class McpAppModelContext {
  private readonly latest = new Map<
    string,
    {
      id: string
      capture?: McpAppModelContextUpdate['capture']
      legacyRow?: string
      raw: string
      quoted: string
      writers: number
    }
  >()

  inspect(itemId: string, removeIf?: string, legacyRow?: string): McpAppContextInspection {
    const saved = this.latest.get(itemId)
    const entry = saved?.legacyRow === legacyRow ? saved : undefined
    if (removeIf !== undefined) {
      if (!entry || entry.id !== removeIf || entry.writers > 0) {
        return 'not-removed'
      }
      this.latest.delete(itemId)
      return null
    }
    return entry ? { id: entry.id, text: entry.raw, inFlight: entry.writers > 0 } : null
  }

  /** Replaces this app's context; empty text clears it. */
  set({ itemId, legacyRow, capture, server, tool, text }: McpAppModelContextUpdate): void {
    this.latest.delete(itemId)
    if (text.trim() === '') {
      return
    }
    makeRoom(this.latest, MAX_APPS, (entry) => entry.writers === 0)
    // The row id needs no escaping; server and tool names are free text, so they stay out of the tag.
    const id = itemId.replace(/[^\w.:-]/g, '_')
    const body = text.replaceAll('</mcp-app-context', '<\\/mcp-app-context')
    this.latest.set(itemId, {
      id: randomUUID(),
      legacyRow,
      capture,
      writers: 0,
      raw: text,
      quoted: `<mcp-app-context id="${id}">\nThe ${server} app (${tool}) in this chat reports:\n${body}\n</mcp-app-context>`
    })
  }

  has(itemId: string): boolean {
    return this.latest.has(itemId)
  }

  reconcile(itemId: string, row: AgentJournalRenderItem | undefined): void {
    const entry = this.latest.get(itemId)
    const saved = entry?.capture
    const app = row?.body.kind === 'tool-call' ? journalMcpApp(row.body) : undefined
    if (
      entry &&
      saved &&
      row &&
      saved.sequence === row.sequence &&
      app &&
      !app.viewId &&
      !app.cancelled &&
      !app.previewState &&
      saved.snapshotPath === app.snapshotPath &&
      saved.documentPath === app.documentPath &&
      saved.server === app.server &&
      saved.tool === app.tool &&
      saved.resourceUri === app.resourceUri
    ) {
      entry.legacyRow = mcpAppLegacyRow(row)
      return
    }
    this.latest.delete(itemId)
  }

  evictable(): boolean {
    return [...this.latest.values()].every((entry) => entry.writers === 0)
  }

  empty(): boolean {
    return this.latest.size === 0
  }

  /** `delivered` clears what was read, not what an app set since. */
  reserve(sessionId: string): McpAppModelContextSend | null {
    if (this.latest.size === 0) {
      return null
    }
    const ownsEntry = (key: string) => contexts.get(sessionId) === this && this.latest.get(key)
    const read = new Map(this.latest)
    for (const entry of read.values()) {
      entry.writers++
    }
    return {
      get text() {
        return [...read]
          .filter(([key, entry]) => ownsEntry(key) === entry)
          .map(([, entry]) => entry.quoted)
          .join('\n\n')
      },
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

// Chats whose apps spoke but that never sent again; the least recent unreserved chat is let go past this.
const MAX_CHATS = 64

export function setMcpAppModelContext(sessionId: string, update: McpAppModelContextUpdate): void {
  const context = contexts.get(sessionId) ?? new McpAppModelContext()
  context.set(update)
  contexts.delete(sessionId)
  if (context.empty()) {
    return
  }
  makeRoom(contexts, MAX_CHATS, (chat) => chat.evictable())
  contexts.set(sessionId, context)
}

export function inspectMcpAppModelContext(
  sessionId: string,
  itemId: string,
  removeIf?: string,
  legacyRow?: string
): McpAppContextInspection {
  const context = contexts.get(sessionId)
  const text = context
    ? context.inspect(itemId, removeIf, legacyRow)
    : removeIf === undefined
      ? null
      : 'not-removed'
  if (context?.empty()) {
    contexts.delete(sessionId)
  }
  return text
}
export function reconcileMcpAppContext(
  sessionId: string,
  changes: readonly { itemId: string; deleted: boolean }[],
  rows: readonly AgentJournalRenderItem[] = []
): void {
  const context = contexts.get(sessionId)
  if (!context && !hasMcpAppActions(sessionId)) {
    return
  }
  for (const { itemId, deleted } of changes) {
    invalidateMcpAppActions(sessionId, itemId)
    if (context?.has(itemId)) {
      context.reconcile(itemId, deleted ? undefined : rows.findLast((row) => row.itemId === itemId))
    }
  }
  if (context?.empty()) {
    contexts.delete(sessionId)
  }
}

export function replaceMcpAppEpoch(sessionId: string, replaced: Promise<JournalEpochCommit>): void {
  const resume = pauseMcpAppActions(sessionId)
  void replaced.then((commit) => {
    // A stale rewind can write its receipt without changing the conversation.
    if (commit.inputChanged || commit.forkInstalled) {
      dropMcpAppModelContext(sessionId)
    }
    resume()
  }, resume)
}

export function dropMcpAppModelContext(sessionId: string): void {
  invalidateMcpAppActions(sessionId)
  contexts.delete(sessionId)
}

/** The chat's pending app context, kept until the turn that carries it reaches the agent's
 *  history, so a send that is retried before any write still carries it. */
export function reserveMcpAppModelContext(
  sessionId: string | undefined
): McpAppModelContextSend | null {
  const context = sessionId === undefined ? undefined : contexts.get(sessionId)
  const send = sessionId === undefined ? null : context?.reserve(sessionId)
  return send && sessionId !== undefined && context
    ? {
        get text() {
          return send.text
        },
        [Symbol.dispose]: () => send[Symbol.dispose](),
        delivered: () => {
          send.delivered()
          if (context.empty() && contexts.get(sessionId) === context) {
            contexts.delete(sessionId)
          }
        }
      }
    : null
}
