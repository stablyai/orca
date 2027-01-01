import { handlePaletteButtonKeyDown } from '@/components/cmd-j/palette-button-keydown'
import React, { useMemo } from 'react'
import { ListFilter, X } from 'lucide-react'
import { CollapsePresence } from '@/components/ui/collapse'
import { syncCommandPaletteGutterTarget } from '@/components/ui/command-palette-gutter'
import { useTranslate } from '@/i18n/use-translate'
import type { PaletteFilterModel } from './palette-filter-options'
import {
  EMPTY_PALETTE_SELECTION,
  isPaletteSelectionActive,
  togglePaletteFilterValue,
  type PaletteFilterField,
  type PaletteFilterSelection
} from './palette-filter'

type Chip = { field: PaletteFilterField; id: string; label: string }

export default function PaletteFilterChips({
  model,
  filter,
  onFilterChange
}: {
  model: PaletteFilterModel
  filter: PaletteFilterSelection
  onFilterChange: (next: PaletteFilterSelection) => void
}): React.JSX.Element {
  const t = useTranslate()
  const chips = useMemo<Chip[]>(() => {
    const hostLabels = new Map(model.hosts.map((host) => [host.id, host.label]))
    const repositoryLabels = new Map(
      model.repositories.map((repository) => [repository.id, repository.label])
    )
    return [
      ...filter.hostIds.map((id) => ({
        field: 'host' as const,
        id,
        label: hostLabels.get(id) ?? id
      })),
      ...filter.projectKeys.map((id) => ({
        field: 'repository' as const,
        id,
        label: repositoryLabels.get(id) ?? t('worktreeJumpPalette.filter.projects', 'Projects')
      }))
    ]
  }, [filter.hostIds, filter.projectKeys, model.hosts, model.repositories, t])

  return (
    // Sidebar-seeded scope is metadata; avoid implying the user chose filters here.
    <CollapsePresence value={isPaletteSelectionActive(filter) ? chips : null} className="shrink-0">
      {(shownChips) => (
        <div className="pt-2">
          <div
            ref={syncCommandPaletteGutterTarget}
            data-slot="palette-filter-chips"
            className="flex h-6 shrink-0 items-center gap-1.5 pl-[25px] pr-[calc(25px+var(--palette-scrollbar-gutter,0px))] text-[11px] text-muted-foreground"
          >
            {/* Why: a fixed anchor the eye can find at one filter, where a bare muted line vanishes. */}
            <ListFilter className="size-3 shrink-0" aria-hidden="true" />
            <span className="sr-only">{t('worktreeJumpPalette.filter.scopedTo', 'Scoped to')}</span>
            {/* Why: horizontal scroll keeps every chip reachable without a hard +N dead-end. */}
            <div className="scrollbar-sleek flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
              {shownChips.map((chip, index) => (
                <React.Fragment key={`${chip.field}:${chip.id}`}>
                  {index > 0 ? (
                    <span className="shrink-0 opacity-50" aria-hidden="true">
                      ·
                    </span>
                  ) : null}
                  <button
                    type="button"
                    onKeyDown={handlePaletteButtonKeyDown}
                    onClick={() =>
                      onFilterChange(togglePaletteFilterValue(filter, chip.field, chip.id))
                    }
                    aria-label={t(
                      'worktreeJumpPalette.filter.removeChip',
                      'Remove filter {{value0}}',
                      {
                        value0: chip.label
                      }
                    )}
                    className="group flex h-6 max-w-[140px] shrink-0 items-center gap-1 rounded-sm px-1.5 text-muted-foreground transition-colors hover:text-foreground focus-visible:bg-accent focus-visible:text-foreground"
                  >
                    <span className="min-w-0 truncate">{chip.label}</span>
                    {/* Space stays reserved so revealing the dismiss does not shift the row. */}
                    <X
                      className="size-2.5 shrink-0 opacity-0 transition-opacity group-hover:opacity-70 group-focus-visible:opacity-70"
                      aria-hidden="true"
                    />
                  </button>
                </React.Fragment>
              ))}
            </div>
            <button
              type="button"
              onKeyDown={handlePaletteButtonKeyDown}
              onClick={() => onFilterChange(EMPTY_PALETTE_SELECTION)}
              className="ml-1 -mr-1.5 shrink-0 rounded-md px-1.5 py-0.5 hover:bg-accent hover:text-foreground"
            >
              {t('worktreeJumpPalette.filter.clearAll', 'Clear all')}
            </button>
          </div>
        </div>
      )}
    </CollapsePresence>
  )
}
