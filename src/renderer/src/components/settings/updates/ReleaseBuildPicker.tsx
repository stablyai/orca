import { useMemo, useState } from 'react'
import { Check, ChevronDown, Loader2, RefreshCw } from 'lucide-react'
import { Button } from '../../ui/button'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList
} from '../../ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '../../ui/popover'
import { getIntlLocale } from '@/i18n/i18n'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { cn } from '@/lib/class-names'
import {
  parseDevBuildStamp,
  type ReleaseBuild
} from '../../../../../shared/updater/release-channel'

function formatBuildLabel(build: ReleaseBuild, intlLocale: string = getIntlLocale()): string {
  if (build.name) {
    return build.name
  }
  const stamp = parseDevBuildStamp(build.version)
  if (!stamp) {
    return build.version
  }
  return `${build.version.split('-')[0]} · ${stamp.toLocaleString(intlLocale, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })}`
}

export function ReleaseBuildPicker({
  builds,
  selectedTag,
  runningVersion,
  onSelect,
  onRefresh,
  onRefreshFocusLost,
  refreshing = false,
  disabled,
  placeholder,
  triggerRef,
  contentRef
}: {
  builds: readonly ReleaseBuild[]
  selectedTag: string | null
  /** Marks the build this app is running so it reads as current, not as a switch target. */
  runningVersion?: string | null
  onSelect: (tag: string) => void
  onRefresh?: () => void
  onRefreshFocusLost?: () => void
  refreshing?: boolean
  disabled: boolean
  placeholder: string
  triggerRef?: React.RefObject<HTMLButtonElement | null>
  contentRef?: React.RefObject<HTMLDivElement | null>
}): React.JSX.Element {
  const t = useTranslate()
  const buildLabel = t('auto.components.settings.ReleaseBuildPicker.build', 'Build')
  const searchLabel = t('auto.components.settings.ReleaseBuildPicker.searchLabel', 'Search builds')
  const intlLocale = useIntlLocale()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const languageRevision = useUiLanguageRevision()
  // Clear open when disabled so a later repopulation cannot reopen from stale state.
  if (disabled && open) {
    setOpen(false)
  }
  const entries = useMemo(
    () =>
      builds.map((build) => {
        const label = formatBuildLabel(build, intlLocale)
        return {
          tag: build.tag,
          running: build.version === runningVersion,
          label,
          searchText: `${label} ${build.version} ${build.tag}`.toLowerCase()
        }
      }),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- labels format dates in the UI language.
    [builds, languageRevision, intlLocale, runningVersion]
  )
  const terms = query.trim().toLowerCase().split(/\s+/)
  const filtered = entries.filter((entry) => terms.every((term) => entry.searchText.includes(term)))
  const selected = entries.find((entry) => entry.tag === selectedTag)

  const handleSurfaceBlur = (event: React.FocusEvent): void => {
    const next = event.relatedTarget instanceof Node ? event.relatedTarget : null
    if (next === null) {
      return
    }
    if (contentRef?.current?.contains(next) || triggerRef?.current?.contains(next)) {
      return
    }
    onRefreshFocusLost?.()
  }

  return (
    <Popover
      open={open && !disabled}
      onOpenChange={(nextOpen) => {
        setQuery('')
        setOpen(nextOpen)
      }}
    >
      <PopoverTrigger asChild>
        <Button
          ref={triggerRef}
          type="button"
          variant="outline"
          size="sm"
          role="combobox"
          aria-label={buildLabel}
          aria-expanded={open && !disabled}
          disabled={disabled}
          onBlur={handleSurfaceBlur}
          className="min-w-0 flex-1 justify-between"
        >
          <span className={cn('truncate', !selected && 'text-muted-foreground')}>
            {selected?.label ?? placeholder}
          </span>
          <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        ref={contentRef}
        align="start"
        aria-label={searchLabel}
        className="w-[var(--radix-popover-trigger-width)]"
        onBlur={handleSurfaceBlur}
        onCloseAutoFocus={(event) => {
          if (disabled) {
            event.preventDefault()
          }
        }}
      >
        <Command shouldFilter={false} defaultValue={selectedTag ?? undefined} label={searchLabel}>
          <CommandInput
            value={query}
            onValueChange={setQuery}
            placeholder={t(
              'auto.components.settings.ReleaseBuildPicker.searchPlaceholder',
              'Search builds…'
            )}
            trailing={
              onRefresh ? (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  type="button"
                  className="ms-1 shrink-0"
                  aria-label={t(
                    'auto.components.settings.ReleaseChannelSection.refresh',
                    'Refresh build list'
                  )}
                  // Keep focus stable while spinning; click/key handlers enforce the guard.
                  aria-disabled={refreshing}
                  onClick={() => {
                    if (!refreshing) {
                      onRefresh()
                    }
                  }}
                  // cmdk picks its highlighted row on Enter; isolate this button's activation keys.
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      event.stopPropagation()
                      if (!refreshing) {
                        onRefresh()
                      }
                    }
                  }}
                >
                  {refreshing ? <Loader2 className="animate-spin" /> : <RefreshCw />}
                </Button>
              ) : undefined
            }
          />
          <CommandList label={buildLabel} className="max-h-64">
            <CommandEmpty>
              {t('auto.components.settings.ReleaseBuildPicker.noMatches', 'No matching builds.')}
            </CommandEmpty>
            <CommandGroup>
              {filtered.map((entry) => (
                <CommandItem
                  key={entry.tag}
                  value={entry.tag}
                  selection="palette"
                  onSelect={() => {
                    onSelect(entry.tag)
                    setOpen(false)
                  }}
                >
                  <Check className={cn('size-4', entry.tag !== selectedTag && 'opacity-0')} />
                  <span className="truncate">{entry.label}</span>
                  {entry.running ? (
                    <span className="ms-auto shrink-0 text-xs text-muted-foreground">
                      {t('settings.about.channel.running', 'Running')}
                    </span>
                  ) : null}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
