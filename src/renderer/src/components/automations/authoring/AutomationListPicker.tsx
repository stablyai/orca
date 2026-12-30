import React from 'react'
import { ChevronsUpDown, RotateCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandList,
  CommandSeparator
} from '@/components/ui/command'
import { CommandPlaceItem } from '@/components/ui/command-place-item'
import { useFieldError } from '@/components/ui/field-error'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useWindowedCommandKeys } from '@/components/ui/use-windowed-command-keys'
import { VirtualizedList, VIRTUALIZED_LIST_MIN_ROWS } from '@/components/ui/virtualized-list'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'

export type PickerRow = {
  id: string
  icon: React.ReactNode
  title: string
  detail?: string
  /** Picking it leaves the list open. */
  staysOpen?: boolean
  onPick: () => void
}
export type PickerSection = {
  key: string
  heading?: string
  rows: readonly PickerRow[]
  note?: string | null
}

const RETRY = 'retry'
// The search over about five rows.
const MIN_SPACE_BELOW = 220
const rowKey = (row: PickerRow): string => row.id

/** Not cmdk's `heading`: it scrolls to that when a windowed row is hovered. */
function ListHeading({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <div className="px-2 pt-1.5 pb-1 text-2xs font-medium text-muted-foreground">{children}</div>
  )
}

/** One field over a searched list, in the look of the start page's place menu. */
export function AutomationListPicker({
  label,
  chosen,
  selectedId,
  sections: allSections,
  search,
  failure,
  onRetry,
  error,
  onOpen
}: {
  label: string
  chosen: { icon: React.ReactNode; title: string } | undefined
  selectedId: string
  sections: readonly PickerSection[]
  search: { value: string; placeholder: string; onChange: (query: string) => void }
  failure: string | null
  onRetry: () => void
  error: string | null
  onOpen: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = React.useState(false)
  const [highlighted, setHighlighted] = React.useState('')
  const [side, setSide] = React.useState<'top' | 'bottom'>('bottom')
  const [list, setList] = React.useState<HTMLDivElement | null>(null)
  const trigger = React.useRef<HTMLButtonElement>(null)
  const input = React.useRef<HTMLInputElement>(null)
  const field = useFieldError(error)

  const sections = allSections.filter(({ rows, note }) => rows.length > 0 || note)
  const ids = [...sections.flatMap(({ rows }) => rows.map(rowKey)), ...(failure ? [RETRY] : [])]
  const top = ids[0] ?? ''
  const windowed = ids.length >= VIRTUALIZED_LIST_MIN_ROWS ? ids : null
  // cmdk also picks its first mounted item as the text changes; the top match is that item.
  const [highlightedFor, setHighlightedFor] = React.useState(search.value)
  if (highlightedFor !== search.value || (windowed && !windowed.includes(highlighted))) {
    setHighlightedFor(search.value)
    if (highlighted !== top) {
      setHighlighted(top)
    }
  }
  const { commandProps, moveByKey } = useWindowedCommandKeys({
    ids: windowed,
    highlighted,
    onHighlight: setHighlighted,
    list
  })
  const changeOpen = (next: boolean): void => {
    setOpen(next)
    search.onChange('')
    setHighlightedFor('')
    setHighlighted(next ? selectedId : '')
    if (next) {
      const bottom = trigger.current?.getBoundingClientRect().bottom ?? 0
      setSide(window.innerHeight - bottom >= MIN_SPACE_BELOW ? 'bottom' : 'top')
      onOpen()
    }
  }
  const renderRow = (row: PickerRow): React.JSX.Element => (
    <CommandPlaceItem
      key={row.id}
      id={row.id}
      icon={row.icon}
      title={row.title}
      detail={row.detail}
      selected={row.id === selectedId}
      onSelect={() => {
        row.onPick()
        if (row.staysOpen) {
          input.current?.focus()
        } else {
          setOpen(false)
        }
      }}
    />
  )

  return (
    <Popover open={open} onOpenChange={changeOpen}>
      <PopoverTrigger asChild>
        <Button
          ref={trigger}
          {...field.props}
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-label={chosen ? `${label}: ${chosen.title}` : label}
          className="h-9 w-full justify-between font-normal"
        >
          <span className="inline-flex min-w-0 items-center gap-2.5">
            <span className="text-muted-foreground">{chosen?.icon}</span>
            <span className="truncate">{chosen?.title}</span>
          </span>
          <ChevronsUpDown className="size-4 opacity-50" />
        </Button>
      </PopoverTrigger>
      {field.hint}
      <PopoverContent
        align="start"
        // Search and rows sit 2px further in than a field's text; this puts all icons on one line.
        alignOffset={-2}
        // Chosen once at opening: rows that load or go while typing must not move the search.
        side={side}
        avoidCollisions={false}
        collisionPadding={8}
        tone="menu"
        className="w-[calc(var(--radix-popover-trigger-width)+4px)] p-0"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          input.current?.focus()
        }}
      >
        <Command shouldFilter={false} surface="menu" {...commandProps} onKeyDownCapture={moveByKey}>
          <CommandInput
            ref={input}
            variant="search"
            iconClassName="mr-2.5"
            value={search.value}
            onValueChange={(next) => {
              search.onChange(next)
              list?.scrollTo({ top: 0 })
            }}
            placeholder={search.placeholder}
          />
          <CommandList
            ref={setList}
            className={cn(
              'max-h-[min(21.875rem,calc(var(--radix-popover-content-available-height)-2.5rem))] scroll-py-1.5',
              side === 'top' && 'h-[21.875rem]'
            )}
          >
            {sections.map(({ key, heading, rows, note }, at) => (
              <React.Fragment key={key}>
                {at > 0 ? <CommandSeparator alwaysRender className="mx-0 mb-1.5" /> : null}
                <CommandGroup variant="search">
                  {heading ? <ListHeading>{heading}</ListHeading> : null}
                  <VirtualizedList
                    rows={rows}
                    getRowKey={rowKey}
                    renderRow={renderRow}
                    scrollElement={list}
                    activeRowKey={
                      rows.some(({ id }) => id === highlighted) ? highlighted : undefined
                    }
                    revealActiveRowOnKeyChangeOnly
                    estimateRowHeightPx={32}
                  />
                  {note ? <ListHeading>{note}</ListHeading> : null}
                </CommandGroup>
              </React.Fragment>
            ))}
            {failure ? (
              <>
                <CommandSeparator alwaysRender className="mx-0 mb-1.5" />
                <CommandGroup variant="search">
                  <ListHeading>{failure}</ListHeading>
                  <CommandPlaceItem
                    id={RETRY}
                    icon={<RotateCw className="size-3.5" />}
                    title={t('automations.results.retry', 'Try again')}
                    onSelect={() => {
                      onRetry()
                      input.current?.focus()
                    }}
                  />
                </CommandGroup>
              </>
            ) : null}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
