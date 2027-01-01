import type { AutomationHostCatalogEntry } from './automation-host-catalog-types'
import { uiCollator } from '@/i18n/ui-intl-formatters'
import { compareCodeUnits } from '#shared/text/compare-code-units'

/** Share deterministic picker/list ordering despite response order; precompute sort fields and build one Intl.Collator per rebuild. */

export type AutomationHostCatalogOrderOptions = {
  /** Injectable so tests can prove exactly one collator is built per rebuild. */
  createCollator?: () => Intl.Collator
}

type SortFields = {
  entry: AutomationHostCatalogEntry
  authorityRank: number
  authorityLabel: string
  authorityId: string
  kindRank: number
  label: string
  targetId: string
}

const KIND_RANK: Record<AutomationHostCatalogEntry['kind'], number> = {
  self: 0,
  ssh: 1,
  orphan: 2
}

const COLLATOR_OPTIONS: Intl.CollatorOptions = { sensitivity: 'base', numeric: true }

function defaultCollator(): Intl.Collator {
  return uiCollator(COLLATOR_OPTIONS)
}

function toSortFields(entry: AutomationHostCatalogEntry): SortFields {
  const { authority, selector } = entry.stableRef
  return {
    entry,
    authorityRank: authority.kind === 'desktop' ? 0 : 1,
    authorityLabel: entry.authorityLabel,
    authorityId: authority.kind === 'desktop' ? '' : authority.environmentId,
    kindRank: KIND_RANK[entry.kind],
    label: entry.label,
    targetId: selector.kind === 'ssh' ? selector.targetId : ''
  }
}

export function orderAutomationHostCatalogEntries(
  entries: readonly AutomationHostCatalogEntry[],
  options?: AutomationHostCatalogOrderOptions
): AutomationHostCatalogEntry[] {
  const collator = (options?.createCollator ?? defaultCollator)()
  const decorated = entries.map(toSortFields)
  decorated.sort((a, b) => {
    if (a.authorityRank !== b.authorityRank) {
      return a.authorityRank - b.authorityRank
    }
    if (a.authorityId !== b.authorityId) {
      return (
        collator.compare(a.authorityLabel, b.authorityLabel) ||
        compareCodeUnits(a.authorityId, b.authorityId)
      )
    }
    if (a.kindRank !== b.kindRank) {
      return a.kindRank - b.kindRank
    }
    return collator.compare(a.label, b.label) || compareCodeUnits(a.targetId, b.targetId)
  })
  return decorated.map((fields) => fields.entry)
}
