import React, { useMemo, useState } from 'react'
import { Check } from 'lucide-react'
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import { cn } from '@/lib/class-names'
import { Trans } from 'react-i18next'
import { i18n, translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { isClipboardTextByteLengthOverLimit } from '../../../../shared/clipboard/clipboard-text'
import { getGitHubLabelColor } from '../../../../shared/github/work-items/label-colors'
import { foldSearchText } from '../../../../shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toSearchWords
} from '../../../../shared/quick-open/quick-open-path-search'

export type PickerOption = { key: string; primary: string; secondary?: string; color?: string }

export function buildLabelPickerOptions(
  names: readonly string[],
  colors: Readonly<Record<string, string>>
): PickerOption[] {
  return names.map((name) => ({
    key: name,
    primary: name,
    color: getGitHubLabelColor(colors, name)
  }))
}

export const PULL_REQUEST_PICKER_QUERY_MAX_BYTES = 2 * 1024

function isPullRequestPickerQueryTooLarge(
  query: string,
  maxBytes = PULL_REQUEST_PICKER_QUERY_MAX_BYTES
): boolean {
  return isClipboardTextByteLengthOverLimit(query, maxBytes)
}

export function getPullRequestPickerQueryState(
  query: string,
  stripLeadingAt = false
): {
  queryTooLarge: boolean
  matchQuery: string
} {
  const queryTooLarge = isPullRequestPickerQueryTooLarge(query)
  const trimmedQuery = queryTooLarge ? '' : query.trim()
  // Login pickers accept the @handle form users copy from GitHub, but @me stays
  // the signed-in-user alias rather than a user named "me".
  const shouldStripAt = stripLeadingAt && trimmedQuery.toLowerCase() !== '@me'
  return {
    queryTooLarge,
    matchQuery: shouldStripAt ? trimmedQuery.replace(/^@/, '') : trimmedQuery
  }
}

export function filterPullRequestPickerOptions(
  options: PickerOption[],
  query: string,
  stripLeadingAt = false
): PickerOption[] {
  const { queryTooLarge, matchQuery } = getPullRequestPickerQueryState(query, stripLeadingAt)
  if (queryTooLarge) {
    return []
  }
  const words = toSearchWords(matchQuery)
  if (words.length === 0) {
    return options
  }
  return options.filter((o) => {
    const primary = foldSearchText(o.primary)
    const secondary = foldSearchText(o.secondary ?? '')
    return words.every(
      (word) =>
        includesComposedSearchText(primary, word) || includesComposedSearchText(secondary, word)
    )
  })
}

function pickerFallbackText(
  {
    customValue,
    loading,
    queryTooLarge,
    error,
    emptyText
  }: {
    customValue: string | null
    loading: boolean
    queryTooLarge: boolean
    error: string | null
    emptyText?: string
  },
  t: Translate = translate
): string {
  if (customValue) {
    return t(
      'auto.components.github.PRFilterPickers.pressEnterToUseValue',
      'Press Enter to use the typed value.'
    )
  }
  if (loading) {
    return t('auto.components.github.PRFilterPickers.loading', 'Loading…')
  }
  if (queryTooLarge) {
    return t(
      'auto.components.github.PRFilterPickers.searchTextTooLarge',
      'Search text is too large.'
    )
  }
  return error ?? emptyText ?? t('auto.components.github.PRFilterPickers.noMatches', 'No matches')
}

function PickerStatusMessage(props: {
  hasItems: boolean
  hasMatches: boolean
  customValue: string | null
  loading: boolean
  queryTooLarge: boolean
  error: string | null
  emptyText?: string
}): React.JSX.Element | null {
  const t = useTranslate()
  // Why: cmdk hides CommandEmpty whenever Clear, @me, Unassigned, or a typed value is mounted.
  if (
    !props.hasItems ||
    (!props.loading &&
      !props.queryTooLarge &&
      !props.error &&
      (props.hasMatches || props.customValue))
  ) {
    return null
  }
  const message = pickerFallbackText({ ...props, customValue: null }, t)
  return (
    <div
      data-slot="command-empty"
      cmdk-empty=""
      role="presentation"
      className="px-3 py-2 text-xs text-muted-foreground wrap-anywhere"
    >
      {message}
    </div>
  )
}

// Allow external authors/reviewers missing from the collaborator-only assignable-user list.
export function customPickerValue(
  filtered: PickerOption[],
  { queryTooLarge, matchQuery }: ReturnType<typeof getPullRequestPickerQueryState>,
  allowCustomValue: boolean | undefined
): string | null {
  const show =
    allowCustomValue &&
    matchQuery.length > 0 &&
    !queryTooLarge &&
    !filtered.some((o) => o.key.toLowerCase() === matchQuery.toLowerCase())
  return show ? matchQuery : null
}

function CustomValueItem({
  value,
  onSelect
}: {
  value: string
  onSelect: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <CommandItem
      value={`__custom__:${value}`}
      onSelect={onSelect}
      className="items-center gap-2 px-3 py-1.5 text-xs"
    >
      <span className="min-w-0 truncate text-muted-foreground">
        <Trans
          i18n={i18n}
          defaults={t('auto.components.github.PRFilterPickers.useTypedValue', 'Use <value/>')}
          components={{
            value: <span className="font-medium text-foreground">{value}</span>
          }}
        />
      </span>
    </CommandItem>
  )
}

export function SingleSelectList({
  options,
  activeValue,
  loading,
  error,
  searchPlaceholder,
  emptyText,
  renderOption,
  allowCustomValue,
  stripLeadingAt,
  onSelect
}: {
  options: PickerOption[]
  activeValue: string | null
  loading: boolean
  error: string | null
  searchPlaceholder: string
  emptyText?: string
  renderOption?: (opt: PickerOption) => React.ReactNode
  allowCustomValue?: boolean
  stripLeadingAt?: boolean
  onSelect: (value: string | null) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [query, setQuery] = useState('')
  const filtered = useMemo(
    () => filterPullRequestPickerOptions(options, query, stripLeadingAt),
    [options, query, stripLeadingAt]
  )
  const queryState = getPullRequestPickerQueryState(query, stripLeadingAt)
  const { queryTooLarge } = queryState
  const customValue = customPickerValue(filtered, queryState, allowCustomValue)
  const fallback = pickerFallbackText({ customValue, loading, queryTooLarge, error, emptyText }, t)

  return (
    <Command shouldFilter={false}>
      <CommandInput
        placeholder={searchPlaceholder}
        value={query}
        onValueChange={setQuery}
        className="text-xs"
      />
      <CommandList>
        <CommandEmpty className="wrap-anywhere">{fallback}</CommandEmpty>
        {customValue ? (
          <CustomValueItem value={customValue} onSelect={() => onSelect(customValue)} />
        ) : null}
        {activeValue ? (
          <CommandItem
            value="__clear__"
            onSelect={() => onSelect(null)}
            className="gap-2 px-3 py-1.5 text-xs text-muted-foreground"
          >
            {t('auto.components.github.PRFilterPickers.472c12ae03', 'Clear')}
          </CommandItem>
        ) : null}
        {filtered.map((opt) => {
          const isActive = opt.key === activeValue
          return (
            <CommandItem
              key={opt.key}
              value={opt.key}
              onSelect={() => onSelect(isActive ? null : opt.key)}
              className="items-center gap-2 px-3 py-1.5 text-xs"
            >
              <Check
                className={cn(
                  'size-3 text-muted-foreground',
                  isActive ? 'opacity-70' : 'opacity-0'
                )}
              />
              {renderOption ? renderOption(opt) : <span className="truncate">{opt.primary}</span>}
            </CommandItem>
          )
        })}
      </CommandList>
      <PickerStatusMessage
        hasItems={Boolean(customValue || activeValue || filtered.length > 0)}
        hasMatches={filtered.length > 0}
        customValue={customValue}
        loading={loading}
        queryTooLarge={queryTooLarge}
        error={error}
        emptyText={emptyText}
      />
    </Command>
  )
}

export function MultiSelectList({
  options,
  selected,
  loading,
  error,
  searchPlaceholder,
  emptyText,
  renderOption,
  allowCustomValue,
  stripLeadingAt,
  onChange
}: {
  options: PickerOption[]
  selected: string[]
  loading: boolean
  error: string | null
  searchPlaceholder: string
  emptyText?: string
  renderOption?: (opt: PickerOption) => React.ReactNode
  allowCustomValue?: boolean
  stripLeadingAt?: boolean
  onChange: (next: string[], selection?: { value: string; selected: boolean }) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [query, setQuery] = useState('')
  const filtered = useMemo(
    () => filterPullRequestPickerOptions(options, query, stripLeadingAt),
    [options, query, stripLeadingAt]
  )
  const selectedSet = useMemo(() => new Set(selected), [selected])
  const queryState = getPullRequestPickerQueryState(query, stripLeadingAt)
  const { queryTooLarge } = queryState
  const customValue = customPickerValue(filtered, queryState, allowCustomValue)
  const fallback = pickerFallbackText({ customValue, loading, queryTooLarge, error, emptyText }, t)

  const toggle = (value: string): void => {
    const next = new Set(selectedSet)
    const selected = !selectedSet.has(value)
    if (selected) {
      next.add(value)
    } else {
      next.delete(value)
    }
    onChange([...next], { value, selected })
  }

  return (
    <Command shouldFilter={false}>
      <CommandInput
        placeholder={searchPlaceholder}
        value={query}
        onValueChange={setQuery}
        className="text-xs"
      />
      <CommandList>
        <CommandEmpty className="wrap-anywhere">{fallback}</CommandEmpty>
        {customValue ? (
          <CustomValueItem value={customValue} onSelect={() => toggle(customValue)} />
        ) : null}
        {selected.length > 0 ? (
          <CommandItem
            value="__clear__"
            onSelect={() => onChange([])}
            className="gap-2 px-3 py-1.5 text-xs text-muted-foreground"
          >
            {t('auto.components.github.PRFilterPickers.clearSelected', 'Clear ({{count}})', {
              count: selected.length
            })}
          </CommandItem>
        ) : null}
        {filtered.map((opt) => {
          const isActive = selectedSet.has(opt.key)
          return (
            <CommandItem
              key={opt.key}
              value={opt.key}
              onSelect={() => toggle(opt.key)}
              className="items-center gap-2 px-3 py-1.5 text-xs"
            >
              <Check
                className={cn(
                  'size-3 text-muted-foreground',
                  isActive ? 'opacity-70' : 'opacity-0'
                )}
              />
              {renderOption ? renderOption(opt) : <span className="truncate">{opt.primary}</span>}
            </CommandItem>
          )
        })}
      </CommandList>
      <PickerStatusMessage
        hasItems={Boolean(customValue || selected.length > 0 || filtered.length > 0)}
        hasMatches={filtered.length > 0}
        customValue={customValue}
        loading={loading}
        queryTooLarge={queryTooLarge}
        error={error}
        emptyText={emptyText}
      />
    </Command>
  )
}
