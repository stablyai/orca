import { useMemo } from 'react'
import type { NotionTask } from '../../../../shared/notion/notion-tasks'
import type { QuiboEngineTicket } from '../../../../shared/quibo/control-room-types'
import { waitsForLaunch } from './quibo-held-ticket'
import { attentionTitle } from './quibo-task-attention'
import { engineTaskId } from './quibo-task-items'
import { taskLaunchTicket, type QuiboSourcedTicket, type QuiboWorkItems } from './quibo-work-items'
import { findDrawerTicket } from './use-quibo-drawer-ticket'

/** The tickets that wait for Launch, by the id of their task row; a Notion card stands for its ticket. */
export function useQuiboHeldTasks(
  tickets: readonly QuiboEngineTicket[] | undefined,
  cards: readonly NotionTask[],
  workItems: QuiboWorkItems,
  orgName: string
): ReadonlyMap<string, QuiboSourcedTicket> {
  return useMemo(() => {
    const held = new Map<string, QuiboSourcedTicket>()
    const titles = new Set<string>()
    for (const ticket of tickets?.filter(waitsForLaunch) ?? []) {
      const listed = taskLaunchTicket(workItems, ticket.id)
      if (listed) {
        held.set(engineTaskId(ticket.id), listed)
        if (!ticket.internal) {
          titles.add(attentionTitle(ticket.title))
        }
      }
    }
    for (const card of cards) {
      if (titles.has(attentionTitle(card.title))) {
        // The drawer's own match, so the row and the drawer launch the same ticket.
        const found = findDrawerTicket(
          workItems,
          { kind: 'notion', task: card, boardName: '' },
          orgName
        )
        if (found && !found.internal && waitsForLaunch(found)) {
          held.set(card.id, found)
        }
      }
    }
    return held
  }, [tickets, cards, workItems, orgName])
}
