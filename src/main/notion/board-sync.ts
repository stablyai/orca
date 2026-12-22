import { BoardTicketStore, type BoardTicket } from '../../packages/quibo/src/tickets/board-tickets'
import { syncNotionToBoard } from '../../packages/quibo/src/tickets/notion-sync'
import type { NotionBoardResult } from '../../shared/notion/notion-board'
import { boardTicketsPath } from './notion-slot'
import { resolveNotionSlot } from './organisation-connections'
import { listTasks } from './tasks'

async function boardStore(organisationId: string | undefined): Promise<BoardTicketStore> {
  return new BoardTicketStore(boardTicketsPath(await resolveNotionSlot(organisationId)))
}

export async function listBoardTickets(organisationId?: string): Promise<BoardTicket[]> {
  return (await boardStore(organisationId)).list()
}

export async function syncBoardTickets(organisationId?: string): Promise<NotionBoardResult> {
  const store = await boardStore(organisationId)
  let failure: { error: string; unmapped?: boolean } | null = null
  try {
    const { added, updated } = await syncNotionToBoard(
      {
        listTasks: async (cursor) => {
          const result = await listTasks({
            repoId: null,
            cursor: cursor ?? undefined,
            organisationId
          })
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
