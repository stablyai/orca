import { waitsForPullRequest } from '../../../../packages/quibo/src/bridge/engine-reader'
import type { NotionTask } from '../../../../shared/notion/notion-tasks'
import type { QuiboEngineTicket } from '../../../../shared/quibo/control-room-types'
import { notionTaskToNormalized } from '../task-page/notion/notion-task-adapter'
import type { NormalizedStatusCategory, NormalizedTaskItem } from '../task-page/split-list/types'
import { waitsForLaunch } from './quibo-held-ticket'
import {
  attentionTitle,
  type QuiboTaskAttention,
  type QuiboTaskAttentionLookup
} from './quibo-task-attention'

const ENGINE_PREFIX = 'engine:'

export const engineTaskId = (ticketId: string): string => `${ENGINE_PREFIX}${ticketId}`
export const engineTicketId = (taskId: string): string =>
  taskId.startsWith(ENGINE_PREFIX) ? taskId.slice(ENGINE_PREFIX.length) : taskId

function engineStatusCategory(ticket: QuiboEngineTicket): NormalizedStatusCategory {
  const { status } = ticket
  if (waitsForPullRequest(ticket)) {
    return 'in_review'
  }
  if (status === 'running' || status === 'stopping') {
    return 'in_progress'
  }
  if (status === 'needs-approval' || status === 'needs-owner') {
    return 'in_review'
  }
  if (status === 'done') {
    return 'done'
  }
  if (status === 'cancelled') {
    return 'cancelled'
  }
  return 'todo'
}

function engineStatusLabel(ticket: QuiboEngineTicket): string {
  if (waitsForLaunch(ticket)) {
    return 'Waiting for Launch'
  }
  if (waitsForPullRequest(ticket)) {
    return 'In review'
  }
  const map: Record<string, string> = {
    open: 'Not started',
    waiting: 'Not started',
    running: 'In progress',
    stopping: 'In progress',
    'needs-approval': 'Needs approval',
    'needs-owner': 'Needs owner',
    done: 'Done',
    cancelled: 'Cancelled'
  }
  return map[ticket.status] ?? ticket.status
}

function engineTicketToNormalized(ticket: QuiboEngineTicket): NormalizedTaskItem {
  return {
    id: engineTaskId(ticket.id),
    source: 'native',
    title: `${ticket.cardId} · ${ticket.title}`,
    url: '',
    status: engineStatusLabel(ticket),
    category: engineStatusCategory(ticket),
    priority: null,
    assignees: [],
    editedAt: ticket.updatedAt
  }
}

/** Notion's cards, then the engine tickets that have no card with the same title. An internal one never has. */
export function buildTaskItems(
  cards: readonly NotionTask[],
  tickets: readonly QuiboEngineTicket[]
): NormalizedTaskItem[] {
  const cardTitles = new Set(cards.map((card) => attentionTitle(card.title)))
  return [
    ...cards.map(notionTaskToNormalized),
    ...tickets
      .filter((ticket) => ticket.internal || !cardTitles.has(attentionTitle(ticket.title)))
      .map(engineTicketToNormalized)
  ]
}

export function taskAttention(
  item: NormalizedTaskItem,
  { byTicketId, byTitle }: QuiboTaskAttentionLookup
): QuiboTaskAttention | null {
  const found =
    item.source === 'notion'
      ? byTitle.get(attentionTitle(item.title))
      : byTicketId.get(engineTicketId(item.id))
  return found ?? null
}
