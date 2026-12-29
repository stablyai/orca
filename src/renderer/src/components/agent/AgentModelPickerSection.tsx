import type { ReactNode, Ref } from 'react'
import { Check, Settings, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { CommandGroup, CommandItem } from '@/components/ui/command'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import type { AgentPickerChoice } from './agent-picker-search-rows'
import type { AgentDedicatedChoices } from '#shared/agent-launch/choices/agent-launch-choices'
import type { AgentPickerEntry } from '#shared/agent-launch/picker/agent-launch-picker'

export type AgentModelPickerRow = {
  key: string
  icon: ReactNode
  label: string
  detail?: string
  current?: boolean
  disabled?: boolean
  /** The agent this row starts, and what the row chooses for it. */
  setup?: { entry: AgentPickerEntry; patch?: AgentDedicatedChoices }
  onSelect: (close?: boolean) => void
}

export type AgentModelPickerSectionContent = {
  key: string
  title?: string
  rows: AgentModelPickerRow[]
  onMore?: () => void
  more?: number
}

/** One group of the list, whose heading says how many rows it holds back. */
export function AgentModelPickerSection({
  section,
  currentKey,
  shown,
  shownRef,
  disabled,
  onMore,
  onSelect
}: {
  section: AgentModelPickerSectionContent
  currentKey: string | undefined
  /** The row whose setup is open, which anchors it. */
  shown: AgentModelPickerRow | undefined
  shownRef: Ref<HTMLDivElement>
  disabled?: boolean
  onMore: () => void
  onSelect: (row: AgentModelPickerRow, current: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div role="group" aria-label={section.title}>
      {section.title ? (
        <div className="flex h-8 items-center justify-between pt-1 pr-1 pl-3 text-xs font-medium text-muted-foreground">
          {section.title}
          {section.more ? (
            <Button
              type="button"
              variant="ghost-muted"
              size="xs"
              onKeyDown={(event) => event.stopPropagation()}
              onClick={() => {
                section.onMore?.()
                onMore()
              }}
            >
              {t('agentPicker.countMore', '{{count}} more', { count: section.more })}
            </Button>
          ) : null}
        </div>
      ) : null}
      <CommandGroup>
        {section.rows.map((row) => {
          const current = row.current ?? row.key === currentKey
          return (
            <CommandItem
              key={row.key}
              ref={row === shown ? shownRef : undefined}
              value={row.key}
              selection="palette"
              density="search"
              disabled={disabled || row.disabled}
              data-current={current}
              aria-current={current || undefined}
              onMouseDown={(event) => event.preventDefault()}
              onSelect={() => onSelect(row, current)}
            >
              {row.icon}
              <span
                className="flex min-w-0 flex-1 items-baseline justify-between gap-2"
                title={[row.label, row.detail].filter(Boolean).join(' · ')}
              >
                {/* The source gives way first: variants of one model differ at the end of the name. */}
                <span className={cn('shrink-0 truncate', row.detail ? 'max-w-4/5' : 'max-w-full')}>
                  {row.label}
                </span>
                {row.detail ? (
                  <span className="min-w-0 truncate text-right text-xs text-muted-foreground">
                    {row.detail}
                  </span>
                ) : null}
              </span>
              {current ? <Check className="size-3.5 text-muted-foreground" /> : null}
            </CommandItem>
          )
        })}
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
      onKeyDown={(event) => event.stopPropagation()}
      onClick={settings.onSelect}
    >
      <Settings className="size-3.5" />
    </Button>
  )
}
