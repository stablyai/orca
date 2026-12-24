import {
  EXTERNAL_PHASES,
  type ExternalHolder,
  type ExternalPhase,
  type MirroredTicket
} from '../contracts'
import type { HerdrTask } from './herdr-tasks'
import type { NotionCard } from './notion-cards'

type Standing = { heldBy: ExternalHolder | null; phase: ExternalPhase }

const CARD_PHASES: Readonly<Record<string, ExternalPhase>> = {
  'not started': 'queued',
  blocked: 'queued',
  'in progress': 'implementation',
  review: 'review',
  'to test': 'verification',
  testing: 'verification',
  'to be deployed': 'deploy',
  'test in production': 'deploy',
  deployed: 'done',
  done: 'done'
}

const cardPhase = (card: NotionCard | null): ExternalPhase | null => {
  const status = card?.status?.trim().toLowerCase() ?? ''
  return Object.hasOwn(CARD_PHASES, status) ? CARD_PHASES[status] : null
}

const herdrPhase = ({ phase }: HerdrTask): ExternalPhase =>
  EXTERNAL_PHASES.find((known) => known === phase) ?? 'unknown'

/** Who has the ticket and how far it is. Sources that contradict each other give 'unknown'. */
export function standingOf(
  task: HerdrTask | null,
  card: NotionCard | null,
  kept: boolean
): Standing {
  const said = cardPhase(card)
  if (said === 'done') {
    return { heldBy: 'finished', phase: 'done' }
  }
  if (task?.over) {
    if (!task.read) {
      return { heldBy: 'herdr', phase: 'unknown' }
    }
    if (!card) {
      return { heldBy: 'finished', phase: 'done' }
    }
    // herdr is done with it, but the card still has to be tested or deployed.
    const goesOn = said === 'review' || said === 'verification' || said === 'deploy'
    return { heldBy: 'herdr', phase: goesOn ? said : 'unknown' }
  }
  if (task) {
    // herdr stops recording once everything is merged, so its own phase stays behind.
    const merged =
      task.pullRequests.length > 0 && task.pullRequests.every(({ state }) => state === 'merged')
    if (merged && said === 'deploy') {
      return { heldBy: 'herdr', phase: 'deploy' }
    }
    const phase = herdrPhase(task)
    const early = phase === 'spec' || phase === 'queued'
    return early && task.pullRequests.length === 0 && !kept
      ? { heldBy: null, phase }
      : { heldBy: 'herdr', phase }
  }
  if (said === 'queued' && !kept) {
    return { heldBy: null, phase: 'queued' }
  }
  return { heldBy: kept ? 'herdr' : 'outside', phase: said ?? 'unknown' }
}

const PRIORITIES: Readonly<Record<string, number>> = { urgent: 3, high: 2, medium: 1 }

function bodyOf(task: HerdrTask | null, url: string | null, heldBy: ExternalHolder | null): string {
  const lines = url ? [`Notion: ${url}`] : []
  if (heldBy !== null) {
    return [...lines, ...(task ? [`herdr: ${task.folder}`] : [])].join('\n')
  }
  if (task && task.documents.length > 0) {
    lines.push(
      '',
      'The research and spec so far are in these files. Read them first and do not restart the research:',
      ...task.documents.map((path) => `- ${path}`)
    )
  }
  return lines.join('\n')
}

const oneLine = (title: string): string => title.replace(/[\p{Cc}\s]+/gu, ' ').trim()

export type PlanInput = {
  tasks: readonly HerdrTask[]
  cards: readonly NotionCard[]
  heldKeys: readonly string[]
  /** The project of a ticket by the repository of its first pull request, if it has one. */
  projectOf: (repo: string | null) => string
}

/** One ticket per card or folder; a card and a folder of the same ticket become one. */
const keyOrder = new Intl.Collator('en', { numeric: true })

export function planTickets({ tasks, cards, heldKeys, projectOf }: PlanInput): MirroredTicket[] {
  const held = new Set(heldKeys)
  const byKey = new Map(tasks.map((task) => [task.key, task]))
  const byPage = new Map(tasks.flatMap((task) => (task.pageId ? [[task.pageId, task]] : [])))
  const used = new Set<HerdrTask>()
  const pairs: { task: HerdrTask | null; card: NotionCard | null }[] = []
  for (const card of new Map(cards.map((each) => [each.id, each])).values()) {
    // The key first: a folder may link to another page, such as its test report.
    const task = (card.key ? byKey.get(card.key) : byPage.get(card.id)) ?? null
    if (task) {
      used.add(task)
    }
    pairs.push({ task, card })
  }
  pairs.push(...tasks.filter((task) => !used.has(task)).map((task) => ({ task, card: null })))
  const taken = new Set(cards.map(({ id }) => id))
  return pairs
    .map(({ task, card }) => {
      const key = card?.key ?? task?.key ?? null
      const { heldBy, phase } = standingOf(task, card, key !== null && held.has(key))
      const url = card?.url ?? task?.url ?? null
      const pageId = task?.pageId && !taken.has(task.pageId) ? task.pageId : null
      return {
        id: card?.id ?? pageId,
        key,
        heldBy,
        phase,
        status: card?.status ?? null,
        url,
        pullRequests: task?.pullRequests ?? [],
        createdAt: card?.createdAt ?? null,
        title: oneLine(card?.title || task?.title || '') || (key ?? 'Untitled'),
        body: bodyOf(task, url, heldBy),
        projectId: projectOf(task?.pullRequests[0]?.repo ?? null),
        priority: PRIORITIES[card?.priority?.trim().toLowerCase() ?? ''] ?? 0,
        workflowName: task?.flow ?? null
      }
    })
    .sort((a, b) => keyOrder.compare(a.key ?? '', b.key ?? ''))
}
