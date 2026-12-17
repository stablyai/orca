// What a chat's MCP Apps told its agent since the last turn: the next turn carries it once, after which it is in the agent's history.

import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { JournalEpochCommit } from '../agent-session-journal/context-epochs/journal-epoch-replacements'
import {
  type AgentJournalMcpApp,
  journalMcpApp
} from '../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import {
  hasMcpAppActions,
  invalidateMcpAppActions,
  pauseMcpAppActions,
  replacingMcpAppEpoch
} from './mcp-app-action-guard'
import { type CurrentView, currentView, reconcileContextView } from './mcp-app-context-view'
import { randomUUID } from 'node:crypto'
import type { McpAppContextInspection } from '../../../shared/rpc-contract/structured-agent-session/structured-agent-session-mcp-app-params'

const MAX_APPS = 8
export const MCP_APP_MODEL_CONTEXT_MAX_BYTES = 16 * 1024

export type McpAppModelContextUpdate = {
  itemId: string
  viewId?: string
  legacyRow?: string
  capture?: AgentJournalMcpApp & { sequence: number }
  server: string
  tool: string
  text: string
}

function canEvict(entry: { writers: number; validating: number }): boolean {
  return entry.writers === 0 && entry.validating === 0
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
      itemId: string
      viewId?: string
      legacyRow?: string
      capture?: McpAppModelContextUpdate['capture']
      raw: string
      quoted: string
      validating: number
      writers: number
    }
  >()

  inspect(
    key: string,
    removeIf?: string,
    viewId?: string,
    legacyRow?: string
  ): McpAppContextInspection {
    const saved = this.latest.get(key)
    const entry = saved?.viewId === viewId && saved?.legacyRow === legacyRow ? saved : undefined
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
  set({ itemId, viewId, legacyRow, capture, server, tool, text }: McpAppModelContextUpdate): void {
    const key = itemId
    this.latest.delete(key)
    if (text.trim() === '') {
      return
    }
    makeRoom(this.latest, MAX_APPS, canEvict)
    // The row id needs no escaping; server and tool names are free text, so they stay out of the tag.
    const id = itemId.replace(/[^\w.:-]/g, '_')
    const body = text.replaceAll('</mcp-app-context', '<\\/mcp-app-context')
    this.latest.set(key, {
      id: randomUUID(),
      itemId,
      viewId,
      legacyRow,
      capture,
      validating: 0,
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
    if (entry && !reconcileContextView(entry, row)) {
      this.latest.delete(itemId)
    }
  }

  evictable(): boolean {
    return [...this.latest.values()].every(canEvict)
  }

  empty(): boolean {
    return this.latest.size === 0
  }

  /** `delivered` clears what was read, not what an app set since. */
  async reserve(sessionId: string, owns: CurrentView): Promise<McpAppModelContextSend | null> {
    const read = new Map(this.latest)
    const current = await Promise.all(
      [...read.values()].map(async (entry) => {
        entry.validating++
        try {
          let generation = entry.legacyRow
          let valid = await owns(sessionId, entry.itemId, entry.viewId, generation)
          if (generation !== entry.legacyRow) {
            generation = entry.legacyRow
            valid = await owns(sessionId, entry.itemId, entry.viewId, generation)
          }
          return { generation, valid }
        } catch {
          return null
        }
      })
    )
    for (const entry of read.values()) {
      entry.validating--
    }
    if (replacingMcpAppEpoch(sessionId) || contexts.get(sessionId) !== this) {
      return null
    }
    let index = 0
    for (const [key, entry] of read) {
      const checked = current[index++]
      if (this.latest.get(key) !== entry || !checked || checked.generation !== entry.legacyRow) {
        read.delete(key)
      } else if (!checked.valid) {
        read.delete(key)
        this.latest.delete(key)
      }
    }
    if (read.size === 0) {
      return null
    }
    for (const entry of read.values()) {
      entry.writers++
    }
    const ownsEntry = (key: string) => contexts.get(sessionId) === this && this.latest.get(key)
    let withheld = false
    return {
      get text() {
        withheld = replacingMcpAppEpoch(sessionId)
        if (withheld) {
          return ''
        }
        return [...read.values()]
          .filter((entry) => ownsEntry(entry.itemId) === entry)
          .map((entry) => entry.quoted)
          .join('\n\n')
      },
      [Symbol.dispose]: () => {
        for (const entry of read.values()) {
          entry.writers--
        }
      },
      delivered: () => {
        if (withheld) {
          return
        }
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
  invalidateMcpAppActions(sessionId, update.itemId, update)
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
  viewId?: string,
  legacyRow?: string
): McpAppContextInspection {
  const context = contexts.get(sessionId)
  const text = context
    ? context.inspect(itemId, removeIf, viewId, legacyRow)
    : removeIf === undefined
      ? null
      : 'not-removed'
  if (context?.empty()) {
    contexts.delete(sessionId)
  }
  return text
}
/** Invalidate even reserved entries as soon as the journal replaces their view. */
export function reconcileMcpAppContext(
  sessionId: string,
  changes: readonly { itemId: string; deleted: boolean }[],
  rows: readonly AgentJournalRenderItem[] = []
): void {
  const context = contexts.get(sessionId)
  const active = hasMcpAppActions(sessionId)
  if (!context && !active) {
    return
  }
  for (const { itemId, deleted } of changes) {
    if (!active && !context?.has(itemId)) {
      continue
    }
    const row = deleted ? undefined : rows.findLast((item) => item.itemId === itemId)
    const body = row?.body
    const app = body?.kind === 'tool-call' ? journalMcpApp(body) : undefined
    // A legacy write can reuse both the row key and the snapshot contents.
    const view = app?.viewId ? app : undefined
    invalidateMcpAppActions(sessionId, itemId, view)
    context?.reconcile(itemId, row)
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
export async function reserveMcpAppModelContext(
  sessionId: string | undefined,
  owns: CurrentView = currentView
): Promise<McpAppModelContextSend | null> {
  if (sessionId === undefined || replacingMcpAppEpoch(sessionId)) {
    return null
  }
  const context = contexts.get(sessionId)
  if (!context) {
    return null
  }
  const send = await context.reserve(sessionId, owns)
  if (context.empty() && contexts.get(sessionId) === context) {
    contexts.delete(sessionId)
  }
  return send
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
