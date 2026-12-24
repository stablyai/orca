import type { NotionTask } from '../../../../shared/notion/notion-tasks'
import type { QuiboEngineTicket } from '../../../../shared/quibo/control-room-types'

type CardTicket = Pick<QuiboEngineTicket, 'title' | 'internal' | 'externalId' | 'facts'>

const NOTION_HOST = /(?:^|\.)notion\.(?:so|site|com)$/

const pageId = (id: string): string => id.replaceAll('-', '').toLowerCase()
const titleOf = ({ title }: { title: string }): string => title.trim().toLowerCase()

function pageOfUrl(value: string | null | undefined): string | null {
  const url = value ? URL.parse(value) : null
  const id =
    url && NOTION_HOST.test(url.hostname) ? /[0-9a-f]{32}$/i.exec(pageId(url.pathname)) : null
  return id && id[0].toLowerCase()
}

/**
 * The tickets each card stands for: the one that names its page, else those with its title. More
 * than one means nobody can tell which. An internal ticket never has a card.
 */
export function matchCards<T extends CardTicket>(
  cards: readonly Pick<NotionTask, 'id' | 'title'>[],
  tickets: readonly T[]
): Map<string, T[]> {
  const byPage = new Map<string, T[]>()
  const byTitle = new Map<string, T[]>()
  for (const ticket of tickets) {
    if (!ticket.internal) {
      const page = ticket.externalId
        ? pageId(ticket.externalId)
        : pageOfUrl(ticket.facts?.sourceUrl)
      const [map, key] = page ? [byPage, page] : [byTitle, titleOf(ticket)]
      map.set(key, [...(map.get(key) ?? []), ticket])
    }
  }
  return new Map(
    cards.flatMap((card) => {
      const paged = byPage.get(pageId(card.id))
      // The mirrored ticket is the card's own; others only link to the page.
      const own = paged?.filter(({ externalId }) => externalId)
      const found = own?.length ? own : (paged ?? byTitle.get(titleOf(card)))
      return found ? [[card.id, found] as const] : []
    })
  )
}
