import type { Translate } from '@/i18n/use-translate'
import type { PaletteExtraSource } from '@/components/cmd-j/palette-extra-results'
import {
  CONTINUED_SECTION_HEADER_ID_SUFFIX,
  type PaletteItem,
  type PaletteListEntry
} from '../worktree-jump-palette-model'

export type VisiblePaletteExtraSection = {
  source: Pick<PaletteExtraSource, 'id' | 'sectionLabel' | 'emptyQueryPlacement' | 'typedPlacement'>
  visible: readonly PaletteItem[]
  overflowCount: number
  /** There are more than `overflowCount` can tell. */
  hasMore?: boolean
  leads: boolean
  /** Rows that came too late for the source's own slot. */
  atListEnd?: boolean
}

/** The empty query places sections by their empty-query placement; typed queries by leadership, then their placement hint. */
export type PaletteExtraSlot =
  | { emptyQuery: NonNullable<PaletteExtraSource['emptyQueryPlacement']> }
  | 'leading'
  | 'list-end'
  | PaletteExtraSource['typedPlacement']

export function buildPaletteExtraSectionEntries(
  sections: readonly VisiblePaletteExtraSection[],
  slot: PaletteExtraSlot,
  t: Translate,
  onExpandSection: (sectionKey: string) => void
): PaletteListEntry[] {
  const entries: PaletteListEntry[] = []
  for (const { source, visible, overflowCount, hasMore, leads, atListEnd = false } of sections) {
    const inSlot =
      typeof slot === 'object'
        ? (source.emptyQueryPlacement ?? 'last') === slot.emptyQuery
        : slot === 'list-end' || atListEnd
          ? slot === 'list-end' && atListEnd
          : slot === 'leading'
            ? leads
            : !leads && source.typedPlacement === slot
    if (!inSlot || (visible.length === 0 && overflowCount === 0 && !hasMore)) {
      continue
    }
    const idSuffix = atListEnd ? CONTINUED_SECTION_HEADER_ID_SUFFIX : ''
    entries.push({
      id: `__header_extra_${source.id}__${idSuffix}`,
      type: 'section-header',
      label: source.sectionLabel(t)
    })
    entries.push(...visible)
    if (overflowCount > 0 || hasMore) {
      entries.push({
        id: `__hint_extra_${source.id}_overflow__${idSuffix}`,
        type: 'hint',
        label:
          overflowCount > 0
            ? t('worktreeJumpPalette.renderCapOverflow', '{{value0}} more', {
                value0: overflowCount
              })
            : '',
        onSeeMore: () => onExpandSection(`extra:${source.id}`)
      })
    }
  }
  return entries
}
