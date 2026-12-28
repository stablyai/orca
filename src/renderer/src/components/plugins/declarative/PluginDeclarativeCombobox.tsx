import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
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

type ComboboxOption = PluginDeclarativeProps<'Combobox'>['options'][number]

/**
 * cmdk matches and ranks on an item's `value` and keeps it only while that string is unchanged:
 * folding the label and description in makes a label or description change update the search text
 * in place, so the item keeps its highlight instead of remounting.
 */
function commandItemValue(option: ComboboxOption): string {
  return JSON.stringify([option.value, option.label, option.description ?? ''])
}

/** The option's own value from a command item value, or '' for anything else. */
function optionValueOfItemValue(value: string): string {
  if (!value.startsWith('[')) {
    return ''
  }
  try {
    const parsed: unknown = JSON.parse(value)
    return Array.isArray(parsed) && typeof parsed[0] === 'string' ? parsed[0] : ''
  } catch {
    return ''
  }
}

/**
 * Keeps the two aria links cmdk cannot: the trigger's `aria-controls` names its listbox (cmdk's
 * own id), and the search input's `aria-activedescendant` follows the highlight even when a value
 * set from outside (a host ack, options arriving) moves it without cmdk's own value setter.
 */
function ComboboxAriaSync({
  inputRef,
  triggerRef,
  active
}: {
  inputRef: React.RefObject<HTMLInputElement | null>
  triggerRef: React.RefObject<HTMLButtonElement | null>
  active: string
}): null {
  const sync = useCallback(() => {
    const input = inputRef.current
    const trigger = triggerRef.current
    const root = input?.closest('[cmdk-root]')
    if (!input || !root) {
      return
    }
    const list = root.querySelector('[cmdk-list]')
    if (list?.id && trigger) {
      trigger.setAttribute('aria-controls', list.id)
    }
    const item = Array.from(root.querySelectorAll('[cmdk-item]')).find(
      (element) => element.getAttribute('data-value') === active
    )
    if (item?.id) {
      if (input.getAttribute('aria-activedescendant') !== item.id) {
        input.setAttribute('aria-activedescendant', item.id)
      }
    } else if (input.hasAttribute('aria-activedescendant')) {
      input.removeAttribute('aria-activedescendant')
    }
  }, [active, inputRef, triggerRef])
  useLayoutEffect(() => {
    sync()
    const trigger = triggerRef.current
    return () => {
      trigger?.removeAttribute('aria-controls')
    }
  }, [sync, triggerRef])
  // Why: cmdk rewrites aria-activedescendant from a deferred value setter (after its own store
  // emits), so following its writes keeps the attribute on the option we highlight.
  useEffect(() => {
    const input = inputRef.current
    if (!input) {
      return
    }
    const observer = new MutationObserver(sync)
    observer.observe(input, { attributes: true, attributeFilter: ['aria-activedescendant'] })
    return () => observer.disconnect()
  }, [inputRef, sync])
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
  const t = useTranslate()
  const inputRef = useRef<HTMLInputElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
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
  // cmdk highlights the item whose value matches its controlled value: keep it controlled, by
  // option value, so an outside pick (a host ack, options arriving) moves the highlight while the
  // list stays mounted and a renamed option keeps it.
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
  const activeOption = props.options.find((option) => option.value === active)
  const activeItemValue = activeOption ? commandItemValue(activeOption) : ''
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
            ref={triggerRef}
            id={id}
            type="button"
            variant="outline"
            size="sm"
            role="combobox"
            aria-expanded={open}
            aria-haspopup="listbox"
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
          align="start"
          className="flex max-h-(--radix-popover-content-available-height) w-[max(var(--radix-popover-trigger-width),16rem)] flex-col"
        >
          <Command
            filter={composedCommandFilter}
            value={activeItemValue}
            onValueChange={(next) => setActive(optionValueOfItemValue(next))}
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
                  key={option.value}
                  value={commandItemValue(option)}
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
            <ComboboxAriaSync
              inputRef={inputRef}
              triggerRef={triggerRef}
              active={activeItemValue}
            />
          </Command>
        </PopoverContent>
      </Popover>
    </LabelledField>
  )
}
