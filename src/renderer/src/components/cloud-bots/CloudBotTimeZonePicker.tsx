// A searchable time-zone picker for a schedule: zones read as places with their short names
// ("New York (EST/EDT)"), this computer's zone first, every runtime zone a search away.
import React from 'react'
import { Check, ChevronsUpDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Command, CommandInput, CommandList, CommandOption } from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/class-names'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import {
  getWindowedCommandNavigation,
  useCommandInputActiveDescendant
} from '@/lib/list-interaction/windowed-command-navigation'
import { useWindowedCommandVirtualizer } from '@/lib/list-interaction/use-windowed-command-virtualizer'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { localTimeZone } from './cloud-bot-schedule-draft'
import {
  filterTimeZones,
  knownTimeZones,
  timeZoneLabel,
  timeZoneOption,
  type TimeZoneOption
} from './cloud-bot-time-zones'

const OPTION_HEIGHT = 32
const LIST_MAX_HEIGHT = 288
/** The year whose January and July give each zone's short names; read once, not per render. */
const LABEL_YEAR = new Date().getFullYear()

function useZoneOptions(value: string): TimeZoneOption[] {
  const locale = useIntlLocale()
  return React.useMemo(() => {
    const here = localTimeZone()
    const options = knownTimeZones([here, value]).map((zone) =>
      timeZoneOption(zone, locale, LABEL_YEAR)
    )
    // This computer's zone first: it is the one most schedules want.
    return options.sort((a, b) =>
      a.zone === here ? -1 : b.zone === here ? 1 : a.zone.localeCompare(b.zone)
    )
  }, [locale, value])
}

function ZoneList({
  options,
  value,
  setInputNode,
  onSelect
}: {
  options: TimeZoneOption[]
  value: string
  setInputNode: (node: HTMLInputElement | null) => void
  onSelect: (zone: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const listRef = React.useRef<HTMLDivElement | null>(null)
  const inputRef = React.useRef<HTMLInputElement | null>(null)
  const optionIdPrefix = `${React.useId()}zone`
  const [query, setQuery] = React.useState('')
  const [highlighted, setHighlighted] = React.useState<string | null>(null)
  const filtered = React.useMemo(() => filterTimeZones(options, query), [options, query])
  const ids = React.useMemo(() => filtered.map((option) => option.zone), [filtered])
  const indexById = React.useMemo(() => new Map(ids.map((id, index) => [id, index])), [ids])
  const activeId =
    highlighted !== null && indexById.has(highlighted) ? highlighted : (ids[0] ?? null)
  const activeIndex = activeId === null ? -1 : (indexById.get(activeId) ?? -1)
  const { virtualItems, totalSize, scrollToIndex, scrollToOffset } = useWindowedCommandVirtualizer({
    itemKeys: ids,
    scrollElement: () => listRef.current,
    estimateSize: () => OPTION_HEIGHT,
    activeIndex,
    overscan: 8,
    initialRect: { width: 0, height: LIST_MAX_HEIGHT }
  })
  const setInputRef = React.useCallback(
    (node: HTMLInputElement | null) => {
      inputRef.current = node
      setInputNode(node)
    },
    [setInputNode]
  )
  useCommandInputActiveDescendant(
    inputRef,
    activeIndex >= 0 ? `${optionIdPrefix}-${activeIndex}` : null
  )
  return (
    <Command shouldFilter={false}>
      <CommandInput
        ref={setInputRef}
        value={query}
        onValueChange={(next) => {
          setQuery(next)
          setHighlighted(null)
          scrollToOffset(0)
        }}
        onKeyDown={(event) => {
          const navigation = getWindowedCommandNavigation(event, ids, activeId)
          if (navigation) {
            event.preventDefault()
            if (navigation.targetId !== null) {
              setHighlighted(navigation.targetId)
              scrollToIndex(indexById.get(navigation.targetId) ?? 0, { align: 'auto' })
            }
            return
          }
          if (event.key === 'Enter' && !isImeOwnedKeyboardEvent(event) && activeId !== null) {
            event.preventDefault()
            onSelect(activeId)
          }
        }}
        placeholder={t('cloudBots.schedules.zoneSearch', 'Search cities or zones…')}
      />
      <CommandList ref={listRef} className="max-h-72">
        {filtered.length === 0 ? (
          <div className="py-6 text-center text-sm text-muted-foreground">
            {t('cloudBots.schedules.zoneNone', 'No time zones found.')}
          </div>
        ) : (
          <div className="relative w-full" style={{ height: totalSize }}>
            {virtualItems.map((row) => {
              const option = filtered[row.index]
              if (!option) {
                return null
              }
              return (
                <CommandOption
                  key={option.zone}
                  value={option.zone}
                  id={`${optionIdPrefix}-${row.index}`}
                  aria-posinset={row.index + 1}
                  aria-setsize={filtered.length}
                  selected={option.zone === activeId}
                  onHighlight={() => setHighlighted(option.zone)}
                  onSelect={() => onSelect(option.zone)}
                  className="absolute left-0 top-0 w-full"
                  style={{ height: row.size, transform: `translateY(${row.start}px)` }}
                >
                  <Check
                    className={cn('size-4', value === option.zone ? 'opacity-100' : 'opacity-0')}
                  />
                  <span className="truncate">{option.city}</span>
                  {option.region ? (
                    <span className="truncate text-muted-foreground">{option.region}</span>
                  ) : null}
                  <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                    {option.abbreviations}
                  </span>
                </CommandOption>
              )
            })}
          </div>
        )}
      </CommandList>
    </Command>
  )
}

export function CloudBotTimeZonePicker({
  value,
  onChange,
  defaultOpen = false
}: {
  value: string
  onChange: (zone: string) => void
  /** Fixtures show the list without a click. */
  defaultOpen?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const options = useZoneOptions(value)
  const [open, setOpen] = React.useState(defaultOpen)
  const inputRef = React.useRef<HTMLInputElement | null>(null)
  const selected = options.find((option) => option.zone === value)
  const setInputNode = React.useCallback((node: HTMLInputElement | null) => {
    inputRef.current = node
  }, [])
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-label={t('cloudBots.schedules.zone', 'Time zone')}
          className="w-full justify-between"
        >
          <span className="truncate">
            {timeZoneLabel(selected ?? timeZoneOption(value, locale, LABEL_YEAR))}
          </span>
          <ChevronsUpDown className="size-4 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-[var(--radix-popover-trigger-width)] min-w-[20rem]"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          requestAnimationFrame(() => inputRef.current?.focus())
        }}
      >
        <ZoneList
          options={options}
          value={value}
          setInputNode={setInputNode}
          onSelect={(zone) => {
            onChange(zone)
            setOpen(false)
          }}
        />
      </PopoverContent>
    </Popover>
  )
}
