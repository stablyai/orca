import { useId, useLayoutEffect, useRef, useState } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import { composedCommandFilter } from '@/components/ui/command-composed-filter'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import type { PluginDeclarativeProps } from '#shared/plugins/declarative/plugin-declarative-catalog'
import { usePluginDeclarativeHostValue } from './plugin-declarative-host-value'
import { LabelledField, sendValue, type PluginDeclarativeEmit } from './PluginDeclarativeControls'

/**
 * Points the search input's active descendant at the highlighted option. Why: cmdk recomputes it
 * only from its own value setter, so a value set from outside (a host ack, options arriving) would
 * leave the input pointing at the previous option.
 */
function ActiveDescendantSync({
  inputRef,
  active
}: {
  inputRef: React.RefObject<HTMLInputElement | null>
  active: string
}): null {
  useLayoutEffect(() => {
    const input = inputRef.current
    const root = input?.closest('[cmdk-root]')
    if (!input || !root) {
      return
    }
    const item = Array.from(root.querySelectorAll('[cmdk-item]')).find(
      (element) => element.getAttribute('data-value') === active.trim()
    )
    if (item?.id) {
      input.setAttribute('aria-activedescendant', item.id)
    } else {
      input.removeAttribute('aria-activedescendant')
    }
  })
  return null
}

/** A searchable single choice: typing filters the options; cmdk owns the keyboard and aria. */
export function PluginDeclarativeCombobox({
  props,
  emit
}: {
  props: PluginDeclarativeProps<'Combobox'>
  emit: PluginDeclarativeEmit
}): React.JSX.Element {
  const id = useId()
  const contentId = useId()
  const t = useTranslate()
  const inputRef = useRef<HTMLInputElement | null>(null)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const { value, change, readOnly } = usePluginDeclarativeHostValue({
    value: props.value,
    defaultValue: props.defaultValue,
    fallback: '',
    acked: props.$edit,
    actTarget: props,
    callback: props.onChange?.$callback,
    send: sendValue(emit)
  })
  const disabled = props.disabled === true || readOnly
  const selected = props.options.find((option) => option.value === value)
  const selectedValue = selected?.value ?? ''
  // cmdk highlights the item whose value matches its controlled value: keep it controlled so an
  // outside pick (a host ack, options arriving) moves the highlight while the list stays mounted.
  const [active, setActive] = useState(selectedValue)
  const [seen, setSeen] = useState({ open, disabled, selectedValue })
  if (seen.open !== open || seen.disabled !== disabled || seen.selectedValue !== selectedValue) {
    setSeen({ open, disabled, selectedValue })
    setActive(selectedValue)
    if (seen.open !== open || seen.disabled !== disabled) {
      // Why: a reopened list starts fresh, and turning disabled drops the search with the list.
      setQuery('')
    }
    if (disabled && open) {
      setOpen(false)
    }
  }
  const searchLabel =
    props.searchPlaceholder ?? t('auto.components.plugins.declarative.Combobox.search', 'Search…')
  const changeOpen = (next: boolean): void => {
    setOpen(next)
    setQuery('')
  }
  return (
    <LabelledField id={id} label={props.label} hidden={props.labelHidden}>
      <Popover open={open} onOpenChange={changeOpen}>
        <PopoverTrigger asChild>
          <Button
            id={id}
            type="button"
            variant="outline"
            size="sm"
            role="combobox"
            aria-expanded={open}
            aria-haspopup="listbox"
            aria-controls={open ? contentId : undefined}
            aria-label={props.labelHidden ? props.label : undefined}
            aria-invalid={props.invalid || undefined}
            disabled={disabled}
            className="w-full justify-between"
          >
            <span className={cn('min-w-0 truncate', !selected && 'text-muted-foreground')}>
              {selected?.label ?? props.placeholder ?? ''}
            </span>
            <ChevronDown aria-hidden className="size-3.5 opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          id={contentId}
          align="start"
          className="flex max-h-(--radix-popover-content-available-height) w-[max(var(--radix-popover-trigger-width),16rem)] flex-col"
        >
          <Command
            filter={composedCommandFilter}
            value={active}
            onValueChange={setActive}
            label={searchLabel}
          >
            <CommandInput
              ref={inputRef}
              value={query}
              onValueChange={setQuery}
              placeholder={searchLabel}
            />
            <CommandList label={props.label}>
              <CommandEmpty>
                {props.emptyText ??
                  t('auto.components.plugins.declarative.Combobox.empty', 'No matches')}
              </CommandEmpty>
              {props.options.map((option) => (
                <CommandItem
                  // Why: cmdk stores an item's search text only when its value changes, so a new
                  // label or description needs the item to remount and register its keywords.
                  key={`${option.value}\u0000${option.label}\u0000${option.description ?? ''}`}
                  value={option.value}
                  keywords={[option.label, ...(option.description ? [option.description] : [])]}
                  disabled={option.disabled}
                  onSelect={() => {
                    changeOpen(false)
                    if (option.value !== value) {
                      change(option.value)
                    }
                  }}
                >
                  <Check
                    aria-hidden
                    className={cn('size-3.5 shrink-0', option.value !== value && 'invisible')}
                  />
                  <span className="min-w-0 flex-1 truncate">{option.label}</span>
                  {option.description ? (
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {option.description}
                    </span>
                  ) : null}
                </CommandItem>
              ))}
            </CommandList>
            <ActiveDescendantSync inputRef={inputRef} active={active} />
          </Command>
        </PopoverContent>
      </Popover>
    </LabelledField>
  )
}
