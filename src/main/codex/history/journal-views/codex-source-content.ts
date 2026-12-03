import { boundedFrameItem } from '../../../native-chat/agent-session-wire/publication/history/agent-session-bounded-frame-item'
import { agentJournalItemForWire } from '../../../native-chat/agent-session-wire/publication/history/agent-session-item-wire-form'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { readCodexContentReference } from './codex-content-reference'
import { readCodexThreadItem } from '../../structured/items/codex-thread-item-identity'
import { projectCodexHistoryItem } from './codex-history-projection'
import { readRecord } from '../../app-server/codex-item-field-readers'
import { configuredCodexServerSocket } from '../../app-server/shared-servers/codex-external-server'
import { sharedCodexServerPool } from '../../app-server/shared-servers/codex-shared-server-pool'

const MAX_ITEMS_PER_READ = 100

function fillBody(
  stored: AgentJournalItemBody,
  source: AgentJournalItemBody | null
): AgentJournalItemBody {
  if (stored.kind === 'message' && source?.kind === 'message' && stored.role === source.role) {
    return { ...stored, blocks: source.blocks }
  }
  if (stored.kind === 'tool-call' && source?.kind === 'tool-call' && stored.name === source.name) {
    return { ...stored, input: source.input, output: source.output }
  }
  if (stored.kind === 'diff' && source?.kind === 'diff') {
    return { ...stored, patch: source.patch }
  }
  return { kind: 'status', tone: 'warning', text: 'This item is no longer available in Codex.' }
}

type ReferencedTurn = {
  threadId: string
  turnId: string
  positions: Map<string, number[]>
}

/** Read only the rows on this page. The provider can serve up to 100 items from one turn per call. */
export async function restoreCodexItems(
  rows: AgentJournalRenderItem[],
  present: (item: AgentJournalRenderItem) => AgentJournalRenderItem = (item) => item
): Promise<void> {
  const turns = new Map<string, ReferencedTurn>()
  for (const [index, row] of rows.entries()) {
    const reference = readCodexContentReference(row.body)
    if (!reference) {
      continue
    }
    const { threadId, turnId, itemId } = reference
    const key = JSON.stringify([threadId, turnId])
    let turn = turns.get(key)
    if (!turn) {
      turn = { threadId, turnId, positions: new Map() }
      turns.set(key, turn)
    }
    const positions = turn.positions.get(itemId) ?? []
    positions.push(index)
    turn.positions.set(itemId, positions)
  }
  const socket = configuredCodexServerSocket()
  if (!socket) {
    throw new Error('Reconnect the external Codex app-server to read this conversation.')
  }
  await mapWithConcurrency([...turns.values()], 4, async ({ threadId, turnId, positions }) => {
    const ids = [...positions.keys()]
    for (let start = 0; start < ids.length; start += MAX_ITEMS_PER_READ) {
      const page = ids.slice(start, start + MAX_ITEMS_PER_READ)
      const response = readRecord(
        await sharedCodexServerPool().readExternal(socket, 'thread/items/read', {
          threadId,
          turnId,
          itemIds: page
        })
      )
      const bodies = new Map<string, AgentJournalItemBody | null>()
      for (const value of Array.isArray(response.data) ? response.data : []) {
        const entry = readRecord(value)
        const item = readCodexThreadItem(entry.item)
        if (item && entry.turnId === turnId) {
          bodies.set(item.id, projectCodexHistoryItem(item))
        }
      }
      for (const itemId of page) {
        for (const index of positions.get(itemId) ?? []) {
          const row = rows[index]
          const body = fillBody(row.body, bodies.get(itemId) ?? null)
          if ('codexContent' in body) {
            delete body.codexContent
          }
          rows[index] = present({ ...row, body })
        }
      }
    }
  })
}

export function restoreCodexPage(rows: AgentJournalRenderItem[], bounded: boolean): Promise<void> {
  return restoreCodexItems(rows, (item) => {
    const form = agentJournalItemForWire(item)
    return bounded ? boundedFrameItem(form).item : form.item
  })
}
