// The PR suffixes of the live-work rows: an item's shown PRs, a worker's own.
import type { BotItem } from '../../shared/bots/bot-items'
import type { BotWorkerSummary } from '../../shared/bots/bot-work-list'

const PRS_PER_ITEM = 3

export function itemPrs(item: Pick<BotItem, 'links'>): string {
  const prs = item.links.flatMap((link) =>
    (link.kind === 'pr' || link.kind === 'dispatch') && link.pr?.shown
      ? [`PR #${link.pr.number}`]
      : []
  )
  const shown = [...new Set(prs)]
  const more = shown.length - PRS_PER_ITEM
  return shown.length > 0
    ? ` · ${shown.slice(0, PRS_PER_ITEM).join(', ')}${more > 0 ? ` +${more}` : ''}`
    : ''
}

export function workerPr(worker: BotWorkerSummary): string {
  return worker.pr ? ` · PR #${worker.pr.number}` : ''
}
