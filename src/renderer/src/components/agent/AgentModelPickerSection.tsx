import type { ReactNode, Ref } from 'react'
import { Check } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { CommandGroup, CommandItem } from '@/components/ui/command'
import { useTranslate } from '@/i18n/use-translate'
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
  onSelect: () => void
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
      <CommandGroup className={section.title ? 'pt-0' : undefined}>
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
              <span className="min-w-0 flex-1 truncate">{row.label}</span>
              {row.detail ? (
                <span className="max-w-1/2 shrink-0 truncate text-xs text-muted-foreground">
                  {row.detail}
                </span>
              ) : null}
              {current ? <Check className="size-3.5 text-muted-foreground" /> : null}
            </CommandItem>
          )
        })}
      </CommandGroup>
    </div>
  )
}
