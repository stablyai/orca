import React from 'react'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useTranslate } from '@/i18n/use-translate'
import { updateScrollFade } from '@/lib/dom/horizontal-scroll-fade'
import type { ActivitySourceFilter } from './use-activity-source-filter'
import { ActivityInboxSourceFace } from './ActivityInboxSourceFace'

// Source keys carry a kind, so this never names a source.
const ALL = 'all'

function followScrollFade(row: HTMLDivElement | null): (() => void) | undefined {
  if (!row) {
    return undefined
  }
  updateScrollFade(row)
  const observer = new ResizeObserver(() => updateScrollFade(row))
  observer.observe(row)
  if (row.firstElementChild) {
    observer.observe(row.firstElementChild)
  }
  return () => observer.disconnect()
}

function ChipCount({ count }: { count: number }): React.JSX.Element {
  return <span className="text-2xs leading-none font-normal tabular-nums opacity-70">{count}</span>
}

export function ActivityInboxSourceChips({
  filter
}: {
  filter: Pick<ActivitySourceFilter, 'chips' | 'chipTotal' | 'selected' | 'setSelected'>
}): React.JSX.Element | null {
  const { chips, chipTotal: total, selected, setSelected: onSelect } = filter
  const t = useTranslate()
  if (chips.length < 2) {
    return null
  }
  return (
    <div className="shrink-0 px-2 pb-1.5">
      <div
        ref={followScrollFade}
        onScroll={(event) => updateScrollFade(event.currentTarget)}
        className="min-w-0 overflow-x-auto scrollbar-none mask-[linear-gradient(to_right,transparent,black_var(--fade-start,0px),black_calc(100%_-_var(--fade-end,0px)),transparent)] data-fade-start:[--fade-start:16px] data-fade-end:[--fade-end:72px]"
      >
        <div className="w-max pr-14">
          <ToggleGroup
            type="single"
            value={selected ?? ALL}
            onValueChange={(value) => value && onSelect(value === ALL ? null : value)}
            variant="chip-filter"
            size="toolbar-compact"
            spacing={1}
            aria-label={t('activityInbox.sources.chips', 'Sources')}
          >
            <ToggleGroupItem value={ALL}>
              {t('activityInbox.statusAll', 'All')}
              <ChipCount count={total} />
            </ToggleGroupItem>
            {chips.map((chip) => (
              <ToggleGroupItem key={chip.key} value={chip.key} className="max-w-56">
                <ActivityInboxSourceFace source={chip} />
                <ChipCount count={chip.count} />
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
      </div>
    </div>
  )
}
