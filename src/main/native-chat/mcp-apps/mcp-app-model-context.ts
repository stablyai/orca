// What a chat's MCP Apps told its agent since the last turn: the next turn carries it once, after which it is in the agent's history.

import { getStructuredAgentSessionHost } from '../agent-session-wire/host/structured-agent-session-registry'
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

import { rejectPartialContext, reserveContextEntries } from './mcp-app-context-dispatch'
import type { McpAppModelContextSend } from './mcp-app-context-dispatch'
export type { McpAppModelContextSend } from './mcp-app-context-dispatch'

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
  retired = false
  private readonly latest = new Map<
    string,
    {
      id: string
      owner: { pins: number; writer?: string }
      server: string
      tool: string
      itemId: string
      viewId?: string
      legacyRow?: string
      capture?: McpAppModelContextUpdate['capture']
      raw: string
      quoted: string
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
      if (!entry || entry.id !== removeIf || entry.owner.writer === entry.id) {
        return 'not-removed'
      }
      this.latest.delete(key)
      return null
    }
    return entry
      ? { id: entry.id, text: entry.raw, inFlight: entry.owner.writer === entry.id }
      : null
  }

  /** Replaces this app's context; empty text clears it. */
  set({ itemId, viewId, legacyRow, capture, server, tool, text }: McpAppModelContextUpdate): void {
    const key = itemId
    const previous = this.latest.get(key)
    this.latest.delete(key)
    if (text.trim() === '') {
      return
    }
    makeRoom(this.latest, MAX_APPS, (entry) => entry.owner.pins === 0)
    // The row id needs no escaping; server and tool names are free text, so they stay out of the tag.
    const id = itemId.replace(/[^\w.:-]/g, '_')
    const body = text.replaceAll('</mcp-app-context', '<\\/mcp-app-context')
    this.latest.set(key, {
      id: randomUUID(),
      server,
      tool,
      owner:
        previous &&
        previous.viewId === viewId &&
        previous.legacyRow === legacyRow &&
        previous.server === server &&
        previous.tool === tool
          ? previous.owner
          : { pins: 0 },
      itemId,
      viewId,
      legacyRow,
      capture,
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
    return [...this.latest.values()].every((entry) => entry.owner.pins === 0)
  }

  empty(): boolean {
    return this.latest.size === 0
  }

  /** `delivered` clears what was read, not what an app set since. */
  async reserve(sessionId: string, owns: CurrentView): Promise<McpAppModelContextSend | null> {
    const contexts = hostContexts()
    const checkAdmission = () => {
      if (contexts !== hostContexts() || this.retired || replacingMcpAppEpoch(sessionId)) {
        rejectPartialContext()
      }
    }
    const read = new Map(this.latest)
    const current = await Promise.all(
      [...read.values()].map(async (entry) => {
        entry.owner.pins++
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
      entry.owner.pins--
    }
    checkAdmission()
    if (contexts.get(sessionId) !== this) {
      return null
    }
    let failed = false
    let index = 0
    for (const [key, entry] of read) {
      const checked = current[index++]
      const live = this.latest.get(key)
      if (!live || live.owner !== entry.owner) {
        read.delete(key)
      } else if (!checked || checked.generation !== live.legacyRow) {
        failed = true
      } else if (!checked.valid) {
        read.delete(key)
        if (live === entry) {
          this.latest.delete(key)
        }
      } else {
        read.set(key, live)
      }
    }
    if (failed) {
      rejectPartialContext()
    }
    if (read.size === 0) {
      return null
    }
    return reserveContextEntries(read, this.latest, {
      checkAdmission,
      current: () => hostContexts().get(sessionId) === this,
      onDelivered: () => {
        if (this.empty() && contexts.get(sessionId) === this) {
          contexts.delete(sessionId)
        }
      }
    })
  }
}

// Kept per chat on its host, so a turn that starts its agent again still carries it.
const uninstalled = {}
const pendingByHost = new WeakMap<object, Map<string, McpAppModelContext>>()

function hostContexts() {
  const host = getStructuredAgentSessionHost() ?? uninstalled
  let entries = pendingByHost.get(host)
  if (!entries) {
    entries = new Map()
    pendingByHost.set(host, entries)
  }
  return entries
}

// Chats whose apps spoke but that never sent again; the least recent unreserved chat is let go past this.
const MAX_CHATS = 64

export function setMcpAppModelContext(sessionId: string, update: McpAppModelContextUpdate): void {
  const contexts = hostContexts()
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
  const contexts = hostContexts()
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
  const contexts = hostContexts()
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
  const contexts = hostContexts()
  const resume = pauseMcpAppActions(sessionId)
  void replaced.then((commit) => {
    // A stale rewind can write its receipt without changing the conversation.
    if (commit.inputChanged || commit.forkInstalled) {
      retireContext(contexts, sessionId)
    }
    resume()
  }, resume)
}

export function dropMcpAppModelContext(sessionId: string): void {
  invalidateMcpAppActions(sessionId)
  retireContext(hostContexts(), sessionId)
}

function retireContext(contexts: Map<string, McpAppModelContext>, sessionId: string): void {
  const context = contexts.get(sessionId)
  if (context) {
    context.retired = true
    contexts.delete(sessionId)
  }
}

/** The chat's pending app context, kept until the turn that carries it reaches the agent's
 *  history, so a send that is retried before any write still carries it. */
export async function reserveMcpAppModelContext(
  sessionId: string | undefined,
  owns: CurrentView = currentView
): Promise<McpAppModelContextSend | null> {
  const contexts = hostContexts()
  const context = sessionId === undefined ? undefined : contexts.get(sessionId)
  if (sessionId === undefined || !context) {
    return null
  }
  const send = await context.reserve(sessionId, owns)
  if (context.empty() && contexts.get(sessionId) === context) {
    contexts.delete(sessionId)
  }
  return send
}
