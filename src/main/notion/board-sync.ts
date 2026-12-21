import { homedir } from 'node:os'
import { join } from 'node:path'
import { BoardTicketStore, type BoardTicket } from '../../packages/quibo/src/tickets/board-tickets'
import { syncNotionToBoard } from '../../packages/quibo/src/tickets/notion-sync'
import type { NotionBoardResult } from '../../shared/notion/notion-board'
import { listTasks } from './tasks'

function boardStore(): BoardTicketStore {
  return new BoardTicketStore(join(homedir(), '.orca', 'quibo-board-tickets.json'))
}

export async function listBoardTickets(): Promise<BoardTicket[]> {
  return boardStore().list()
}

export async function syncBoardTickets(): Promise<NotionBoardResult> {
  const store = boardStore()
  let failure: { error: string; unmapped?: boolean } | null = null
  try {
    const { added, updated } = await syncNotionToBoard(
      {
        listTasks: async (cursor) => {
          const result = await listTasks({ repoId: null, cursor: cursor ?? undefined })
          if (!result.ok) {
            failure = { error: result.error, unmapped: result.unmapped }
            throw new Error(result.error)
          }
          return { tasks: result.tasks, nextCursor: result.nextCursor }
        }
      },
      store
    )
    return { ok: true, tickets: store.list(), added, updated }
  } catch (error) {
    return failure ?? { ok: false, error: error instanceof Error ? error.message : 'Sync failed.' }
  }
}
