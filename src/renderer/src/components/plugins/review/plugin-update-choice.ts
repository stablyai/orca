import type { UpdateToInstall } from '../state/plugin-update-approval'
import { isCurrent, updateNeedsApproval, type UpdateCandidate } from './PluginUpdateCandidate'

/** Updates that change access or repository; they land only through their own review. */
export function needsOwnApproval(candidate: UpdateCandidate): boolean {
  return candidate.preview !== null && updateNeedsApproval(candidate.preview)
}

type PluginUpdateChoice = {
  installable: (candidate: UpdateCandidate) => boolean
  /** Installable and ticked. */
  picked: (candidate: UpdateCandidate) => boolean
  /** Shown with a review of their own. */
  approvals: UpdateCandidate[]
  /** Shown as one line each. */
  rows: UpdateCandidate[]
  chosen: UpdateCandidate[]
  /** The only update there is to show, when it needs approval. */
  alone: UpdateCandidate | null
}

/** Sorts the opened updates into reviews and lines, and picks out the ticked ones. */
export function pluginUpdateChoice(
  candidates: readonly UpdateCandidate[],
  skipped: ReadonlySet<string>,
  updated: ReadonlySet<string>
): PluginUpdateChoice {
  const installable = (candidate: UpdateCandidate): boolean =>
    Boolean(candidate.preview) &&
    !candidate.preview?.blockedByKillList &&
    !isCurrent(candidate.entry, candidate.preview) &&
    !candidate.needsOrca &&
    !updated.has(candidate.entry.pluginKey)
  const picked = (candidate: UpdateCandidate): boolean =>
    installable(candidate) && !skipped.has(candidate.entry.pluginKey)
  const approvals = candidates.filter(
    (candidate) => installable(candidate) && needsOwnApproval(candidate)
  )
  const rows = candidates.filter((candidate) => !approvals.includes(candidate))
  return {
    installable,
    picked,
    approvals,
    rows,
    chosen: candidates.filter(picked),
    alone: approvals.length === 1 && rows.length === 0 ? approvals[0] : null
  }
}

/** What to install for the ticked updates; those shown with a review count as reviewed. */
export function updatesToInstall({
  chosen,
  approvals
}: Pick<PluginUpdateChoice, 'chosen' | 'approvals'>): UpdateToInstall[] {
  return chosen.flatMap(({ entry, preview }) =>
    preview
      ? [{ preview, name: entry.name, reviewed: approvals.some((item) => item.entry === entry) }]
      : []
  )
}
