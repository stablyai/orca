import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import { CodexAppServerFrameSizeError } from '../../app-server/codex-app-server-frame-size-error'
import { CodexAppServerTimeoutError } from '../../app-server/codex-app-server-request-error'
import { readRecord, readString } from '../../app-server/codex-item-field-readers'
import { terminalHistoryStatus } from '../../history/journal-views/codex-history-source-facts'
import {
  CODEX_SUBAGENT_ITEM_TYPE,
  readCodexSubagentAnnouncements
} from '../background-work/codex-subagent-activity'
import { CODEX_COLLAB_AGENT_TOOL_CALL_ITEM_TYPE } from '../items/codex-collab-agent-tool-call'
import { readCodexThreadItem, type CodexThreadItem } from '../items/codex-thread-item-identity'
import {
  CODEX_RESTORE_MAX_BYTES,
  CODEX_RESTORE_MAX_OPERATIONS
} from '../journal/codex-structured-journal-translation-restore'
import { savedCodexItemsCheck, type SavedCodexRows } from './codex-kept-saved-items'

const LIST_ITEMS = 'thread/items/list'
type Request = (method: string, params: Record<string, unknown>) => Promise<Record<string, unknown>>

// Only helper recovery reads historical message bodies. The primary snapshot seeds replay.
function replayItem(item: CodexThreadItem, keepCommand: (id: string) => boolean): CodexThreadItem {
  if (
    item.type === CODEX_COLLAB_AGENT_TOOL_CALL_ITEM_TYPE ||
    item.type === CODEX_SUBAGENT_ITEM_TYPE
  ) {
    return item
  }
  if (
    item.type === 'commandExecution' &&
    (keepCommand(item.id) ||
      (item.status !== 'completed' && item.status !== 'failed' && item.status !== 'declined'))
  ) {
    const { aggregatedOutput: _output, ...command } = item
    return command
  }
  return { type: item.type, id: item.id, status: item.status }
}

async function latestTurn(request: Request) {
  const page = await request('thread/turns/list', {
    sortDirection: 'desc',
    limit: 1,
    itemsView: 'notLoaded'
  })
  const turn = readRecord(Array.isArray(page.data) && page.data.length === 1 ? page.data[0] : null)
  const id = readString(turn, 'id')
  const { status, startedAt, completedAt, error } = turn
  if (!id || (status !== 'inProgress' && !terminalHistoryStatus(status))) {
    throw new Error('Missing kept Codex turn state')
  }
  return { id, status, startedAt, completedAt, error, revision: page.itemsRevision }
}

async function readItems(
  request: Request,
  turnId: string,
  keepCommand: (id: string) => boolean,
  itemsSaved?: (items: readonly CodexThreadItem[]) => Promise<boolean>
): Promise<CodexThreadItem[]> {
  const items: CodexThreadItem[] = []
  const ids = new Set<string>()
  const cursors = new Set<string>()
  let cursor: string | null = null
  let limit = 32
  let bytes = 0
  for (;;) {
    let page
    try {
      page = await request(LIST_ITEMS, {
        turnId,
        sortDirection: 'asc',
        cursor,
        limit,
        deferImages: true,
        deferOutput: { commandExecution: true, mcpToolCall: true }
      })
    } catch (error) {
      if (
        !(error instanceof CodexAppServerFrameSizeError) ||
        error.method !== LIST_ITEMS ||
        limit === 1
      ) {
        throw error
      }
      limit /= 2
      continue
    }
    if (!Array.isArray(page.data) || !page.data.length || page.data.length > limit) {
      throw new Error('Invalid kept Codex item page')
    }
    const read: CodexThreadItem[] = []
    for (const row of page.data) {
      const entry = readRecord(row)
      const item = readCodexThreadItem(entry.item)
      if (entry.turnId !== turnId || !item?.id || !item.type || ids.has(item.id)) {
        throw new Error('Invalid kept Codex turn item')
      }
      ids.add(item.id)
      read.push(item)
    }
    if (itemsSaved && !(await itemsSaved(read))) {
      throw new Error('Missing saved item in running oversized Codex turn')
    }
    for (const item of read) {
      const kept = replayItem(item, keepCommand)
      bytes += Buffer.byteLength(JSON.stringify(kept))
      items.push(kept)
    }
    const next = page.nextCursor
    if (next !== null && (typeof next !== 'string' || !next || cursors.has(next))) {
      throw new Error('Invalid kept Codex item cursor')
    }
    bytes += next ? Buffer.byteLength(next) : 0
    if (bytes > CODEX_RESTORE_MAX_BYTES) {
      throw new Error('Kept Codex turn metadata exceeded its size budget')
    }
    if (next === null) {
      return items
    }
    cursors.add(next)
    cursor = next
  }
}

/** A summary omits intermediate messages and commands. Page their identities in live order. */
export async function readOversizedPrimaryTurn(
  input: {
    connection: Pick<CodexAppServerConnection, 'request' | 'relay'>
    threadId: string
    signal?: AbortSignal
    timeoutMs: number
    savedRunning?: ReadonlySet<string>
    savedRows?: SavedCodexRows
    savedHelpers?: ReadonlySet<string>
  },
  deadline: number
): Promise<Record<string, unknown>> {
  const { connection, threadId, signal } = input
  let reads = 0
  const request: Request = async (method, params) => {
    signal?.throwIfAborted()
    const timeoutMs = Math.min(input.timeoutMs, deadline - Date.now())
    if (timeoutMs <= 0 || ++reads > CODEX_RESTORE_MAX_OPERATIONS) {
      throw new CodexAppServerTimeoutError('Codex kept turn exceeded its read budget')
    }
    const reply = connection.request(method, { threadId, ...params }, { timeoutMs })
    const page = await waitForPromiseWithSignal(reply, signal)
    if (Date.now() >= deadline) {
      throw new CodexAppServerTimeoutError('Codex kept turn exceeded its read budget')
    }
    return readRecord(page)
  }
  let first = await latestTurn(request)
  // Even a finished command is restated as running when the relay carried it or saw it end.
  const relayed = new Set<string>()
  for (const work of [connection.relay?.openWork(), connection.relay?.endedWork()]) {
    for (const [owner, id] of work?.command ?? []) {
      if (owner === threadId && id) {
        relayed.add(id)
      }
    }
  }
  const keepCommand = (id: string) =>
    relayed.has(id) || input.savedRunning?.has(`${threadId}\u0000${id}`) === true
  for (let attempt = 0; ; attempt++) {
    // A shared server replays nothing, so an item that finished unseen would never reach the chat.
    const itemsSaved =
      connection.relay?.rebuilt && first.status === 'inProgress'
        ? savedCodexItemsCheck(input, first.id)
        : undefined
    const items = await readItems(request, first.id, keepCommand, itemsSaved)
    const last = await latestTurn(request)
    if (first.id === last.id && first.status === last.status && first.revision === last.revision) {
      // Only a verified turn may claim a shared server's helpers or follow them into their history.
      const claim = connection.relay?.claimHelper
      if (claim) {
        for (const item of items) {
          const children = readCodexSubagentAnnouncements(item, threadId)
          const owned = children.flatMap(({ agentThreadId }) =>
            claim(agentThreadId) ? [agentThreadId] : []
          )
          if (item.type === CODEX_COLLAB_AGENT_TOOL_CALL_ITEM_TYPE) {
            item.receiverThreadIds = owned
          }
        }
      }
      return { ...last, items }
    }
    // The running turn may have finished while its items were being read.
    if (first.id !== last.id || attempt > 0) {
      throw new Error('Kept Codex turn changed during reattach')
    }
    first = last
  }
}
