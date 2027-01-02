import type { ReactNode, Ref } from 'react'
import { Check, ChevronDown, ChevronUp, Settings, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { CommandGroup, CommandItem } from '@/components/ui/command'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { AgentPickerChoice } from './agent-picker-search-rows'
import type { AgentDedicatedChoices } from '#shared/agent-launch/choices/agent-launch-choices'
import type { AgentPickerEntry } from '#shared/agent-launch/picker/agent-launch-picker'
import type { AgentModelJump } from './use-agent-model-rail'

export type AgentModelPickerRow = {
  key: string
  icon?: ReactNode
  label: string
  detail?: string
  current?: boolean
  legacy?: boolean
  disabled?: boolean
  /** Shows or hides further rows in place, rather than picking anything. */
  toggles?: 'open' | 'closed'
  /** The row to light among those it shows: the picked one, else the first. */
  opened?: string
  /** The agent this row starts, and what the row chooses for it; `null` drops any choice. */
  setup?: { entry: AgentPickerEntry; patch?: AgentDedicatedChoices | null }
  /** What the card says for a bot, whose own settings hold its model. */
  bot?: AgentPickerChoice['bot']
  onSelect: (close: boolean) => void
}

export type AgentModelPickerSectionContent = {
  key: string
  title?: string
  rows: AgentModelPickerRow[]
  /** Its models are still loading: rows of the real height hold their place. */
  loading?: boolean
  /** Keeps the 4-row pending slot height after settling so lower groups do not shift. */
  reservedHeight?: boolean
  /** Folds the group again, once opened past its first rows. */
  onFold?: () => void
  /** Its places on the rail: itself, or each of its agents. */
  jumps?: AgentModelJump[]
}

export function modelJumpTarget(
  sections: readonly AgentModelPickerSectionContent[],
  to: AgentModelJump
): AgentModelPickerRow | undefined {
  if (to.isRow) {
    for (const section of sections) {
      const row = section.rows.find((item) => item.key === to.key)
      if (row) {
        return row
      }
    }
    return undefined
  }
  const rows = sections.find((section) => section.key === to.key)?.rows ?? []
  return rows.find((row) => row.current && !row.disabled) ?? rows.find((row) => !row.disabled)
}

const SKELETON_WIDTHS = ['46%', '58%', '40%', '52%']
export const PENDING_GROUP_ROWS = SKELETON_WIDTHS.length

function SkeletonRows({
  count = SKELETON_WIDTHS.length,
  rowClassName = 'px-3'
}: {
  count?: number
  rowClassName?: string
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div role="status">
      <span className="sr-only">{t('agentPicker.catalogLoading', 'Loading models…')}</span>
      {SKELETON_WIDTHS.slice(0, count).map((width) => (
        <div key={width} aria-hidden className={cn('flex h-8 items-center gap-2', rowClassName)}>
          <div className="palette-skeleton-static size-4 rounded-[4px]" />
          <div className="palette-skeleton-static h-2.5 rounded-[4px]" style={{ width }} />
        </div>
      ))}
    </div>
  )
}

/** Holds a group's place at its real row height while its models load; no animation. */
export function AgentModelPickerSkeleton(): React.JSX.Element {
  return <SkeletonRows />
}

/** One group of the list, headed by what its rows have in common. */
export function AgentModelPickerSection({
  section,
  shownKey,
  shownRef,
  disabled,
  onSelect,
  onFold
}: {
  section: AgentModelPickerSectionContent
  /** The row whose setup is open, which anchors it. */
  shownKey: string | undefined
  shownRef: Ref<HTMLDivElement>
  disabled?: boolean
  onSelect: (row: AgentModelPickerRow) => void
  onFold: (section: AgentModelPickerSectionContent) => void
}): React.JSX.Element {
  const t = useTranslate()
  const skeletonCount = section.loading ? Math.max(0, PENDING_GROUP_ROWS - section.rows.length) : 0
  return (
    <div role="group" aria-label={section.title} data-jump={section.key}>
      {section.title ? (
        <div
          data-section-heading=""
          className="sticky top-0 z-10 flex h-7 items-end justify-between gap-2 bg-popover pr-1.5 pb-1 pl-3.5 text-xs font-medium text-muted-foreground"
        >
          <span className="min-w-0 truncate">{section.title}</span>
          {section.onFold ? (
            <button
              type="button"
              className="shrink-0 cursor-pointer rounded-sm px-1 font-normal outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
              onClick={() => onFold(section)}
            >
              {t('agentPicker.showFewer', 'Show fewer')}
            </button>
          ) : null}
        </div>
      ) : null}
      <CommandGroup
        variant="lane"
        className={section.reservedHeight ? 'min-h-[8.5rem]' : undefined}
      >
        {section.rows.map((row) => (
          <CommandItem
            key={row.key}
            ref={row.key === shownKey ? shownRef : undefined}
            value={row.key}
            selection="palette"
            density="lane"
            disabled={disabled || row.disabled}
            data-jump={row.key}
            data-current={row.current}
            aria-current={row.current || undefined}
            aria-expanded={row.toggles && row.toggles === 'open'}
            // Focus stays in the search field, so the arrows keep moving through the list.
            onMouseDown={(event) => event.preventDefault()}
            onSelect={() => onSelect(row)}
          >
            {row.icon ?? (row.toggles === 'open' ? <ChevronUp /> : <ChevronDown />)}
            <span
              className="flex min-w-0 flex-1 items-baseline justify-between gap-2"
              title={[row.label, section.title, row.detail].filter(Boolean).join(' · ')}
            >
              {/* The source gives way first: variants of one model differ at the end of the name. */}
              <span
                className={cn(
                  'shrink-0 truncate',
                  row.detail ? 'max-w-4/5' : 'max-w-full',
                  row.toggles && !row.icon && 'text-muted-foreground'
                )}
              >
                {row.label}
              </span>
              {row.detail ? (
                <span className="min-w-0 truncate text-right text-xs text-muted-foreground">
                  {row.detail}
                </span>
              ) : null}
            </span>
            {row.legacy ? (
              <span
                data-legacy-tag=""
                className="shrink-0 rounded-[4px] bg-foreground/7 px-[5px] py-px text-[10.5px] leading-[14px] text-muted-foreground"
              >
                {t('agentPicker.legacyTag', 'Legacy')}
              </span>
            ) : null}
            {/* Kept on every row, so a check never rewraps one. */}
            <span className="flex size-3.5 shrink-0 items-center justify-center">
              {row.current ? (
                <Check className="size-3.5 text-muted-foreground" />
              ) : row.toggles && row.icon ? (
                row.toggles === 'open' ? (
                  <ChevronUp className="size-3.5 text-muted-foreground" />
                ) : (
                  <ChevronDown className="size-3.5 text-muted-foreground" />
                )
              ) : null}
            </span>
          </CommandItem>
        ))}
        {skeletonCount > 0 ? <SkeletonRows count={skeletonCount} rowClassName="px-1.5" /> : null}
      </CommandGroup>
    </div>
  )
}

/** Clear-search button while typing, or the settings button when the field is empty. */
export function AgentModelPickerSearchTrailing({
  query,
  settings,
  onClear
}: {
  query: string
  settings: AgentPickerChoice | undefined
  onClear: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (query) {
    return (
      <Button
        type="button"
        variant="ghost-muted"
        size="icon-xs"
        tabIndex={-1}
        className="-mr-1"
        aria-label={t('agentPicker.clearSearch', 'Clear search')}
        onMouseDown={(event) => event.preventDefault()}
        onClick={onClear}
      >
        <X className="size-3.5" />
      </Button>
    )
  }
  if (!settings) {
    return null
  }
  return (
    <Button
      type="button"
      variant="ghost-muted"
      size="icon-xs"
      className="-mr-1"
      aria-label={settings.label}
      title={settings.label}
      onClick={settings.onSelect}
    >
      <Settings className="size-3.5" />
    </Button>
  )
}
