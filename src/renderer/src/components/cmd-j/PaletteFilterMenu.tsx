import { handlePaletteButtonKeyDown } from '@/components/cmd-j/palette-button-keydown'
import React, {
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState
} from 'react'
import { ChevronRight, ListFilter, X } from 'lucide-react'
import { Command, CommandGroup, CommandItem, CommandList } from '@/components/ui/command'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { hasPaletteFilterChoices, type PaletteFilterModel } from './palette-filter-options'
import {
  addPaletteFilterValues,
  clearPaletteFilterField,
  EMPTY_PALETTE_FILTER,
  getPaletteFilterSelectionCount,
  isPaletteFilterActive,
  togglePaletteFilterValue,
  type PaletteFilterField,
  type PaletteFilterState
} from './palette-filter'
import { PaletteFilterFieldOptions, type PaletteFilterGroup } from './PaletteFilterFieldOptions'

function CategoryRoot({
  groups,
  onOpenField
}: {
  groups: readonly PaletteFilterGroup[]
  onOpenField: (field: PaletteFilterField) => void
}): React.JSX.Element {
  const listRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    listRef.current?.focus()
  }, [])

  return (
    <CommandList ref={listRef} className="scrollbar-sleek max-h-[280px] py-1 outline-none">
      <CommandGroup>
        {groups.map((group) => {
          const selectedCount = group.selected.length
          return (
            <CommandItem
              key={group.field}
              value={group.field}
              onSelect={() => onOpenField(group.field)}
              className="mx-0.5 flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-2 text-[13px] data-[selected=true]:bg-accent"
            >
              <span className="min-w-0 flex-1 truncate text-foreground">{group.heading}</span>
              {selectedCount > 0 ? (
                <span className="rounded-full bg-primary/85 px-1.5 text-[10px] font-semibold tabular-nums text-primary-foreground">
                  {selectedCount}
                </span>
              ) : (
                <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground/70">
                  {group.options.length}
                </span>
              )}
              <ChevronRight
                className="size-3.5 shrink-0 text-muted-foreground/60"
                aria-hidden="true"
              />
            </CommandItem>
          )
        })}
      </CommandGroup>
    </CommandList>
  )
}

export type PaletteFilterMenuHandle = {
  /** Opens the menu as a trigger click would; false when there is nothing to open. */
  open: () => boolean
}

export default function PaletteFilterMenu({
  ref,
  model,
  filter,
  onFilterChange,
  onRequestInputFocus,
  portalContainer,
  pausedReason = null
}: {
  ref?: React.Ref<PaletteFilterMenuHandle>
  model: PaletteFilterModel
  filter: PaletteFilterState
  onFilterChange: (next: PaletteFilterState) => void
  onRequestInputFocus: () => void
  portalContainer: HTMLElement | null
  /** Set while filters don't apply (showing only bots): the trigger keeps its count but never opens. */
  pausedReason?: string | null
}): React.JSX.Element | null {
  const t = useTranslate()
  const languageRevision = useUiLanguageRevision()
  const [open, setOpen] = useState(false)
  const [activeField, setActiveField] = useState<PaletteFilterField | null>(null)
  const [optionQuery, setOptionQuery] = useState('')

  const groups = useMemo<PaletteFilterGroup[]>(() => {
    const entries: PaletteFilterGroup[] = []
    // Hide single-choice axes; their checkboxes cannot disambiguate anything.
    if (model.hosts.length > 1) {
      entries.push({
        field: 'host',
        heading: t('worktreeJumpPalette.filter.hosts', 'Hosts'),
        options: model.hosts,
        selected: filter.hostIds
      })
    }
    if (model.repositories.length > 1) {
      entries.push({
        field: 'repository',
        // "Projects" is the user-facing term for repository-granular choices; see filter.emptySubtitle.
        heading: t('worktreeJumpPalette.filter.projects', 'Projects'),
        options: model.repositories,
        selected: filter.repoIds
      })
    }
    return entries
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- translate() reads the UI language implicitly.
  }, [filter.hostIds, filter.repoIds, model.hosts, model.repositories, languageRevision, t])

  const activeGroup =
    activeField == null ? null : (groups.find((group) => group.field === activeField) ?? null)

  const selectionCount = getPaletteFilterSelectionCount(filter)
  const active = isPaletteFilterActive(filter)

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      setOpen(nextOpen)
      if (!nextOpen) {
        // Close autofocus waits for the exit animation; keys typed before then belong to the palette.
        onRequestInputFocus()
        return
      }
      // Reset here, not on close: a page swapped in during the exit animation would take focus.
      setActiveField(groups.length === 1 ? groups[0].field : null)
      setOptionQuery('')
    },
    [groups, onRequestInputFocus]
  )

  useImperativeHandle(
    ref,
    () => ({
      open: () => {
        if (pausedReason || !hasPaletteFilterChoices(model)) {
          return false
        }
        handleOpenChange(true)
        return true
      }
    }),
    [handleOpenChange, model, pausedReason]
  )

  const goBackToRoot = useCallback(() => {
    setActiveField(null)
    setOptionQuery('')
  }, [])

  // Escape returns from options to categories when both axes exist.
  const handleEscapeKeyDown = useCallback(
    (event: KeyboardEvent) => {
      if (activeGroup != null && groups.length > 1) {
        event.preventDefault()
        goBackToRoot()
      }
    },
    [activeGroup, goBackToRoot, groups.length]
  )

  const handleCloseAutoFocus = useCallback(
    (event: Event) => {
      // Why: Radix would return focus to the trigger button, leaving typing dead.
      event.preventDefault()
      onRequestInputFocus()
    },
    [onRequestInputFocus]
  )

  if (!hasPaletteFilterChoices(model)) {
    return null
  }

  const triggerContent = (
    <>
      <ListFilter className="size-3.5" aria-hidden="true" />
      <span>{t('worktreeJumpPalette.filter.label', 'Filter')}</span>
      {active ? (
        <span className="rounded-full bg-primary/85 px-1.5 text-[10px] font-semibold tabular-nums text-primary-foreground">
          {selectionCount}
        </span>
      ) : null}
    </>
  )

  if (pausedReason) {
    // Focusable so keyboard users get the reason too; aria-disabled rather than disabled for that.
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          {/* Dimmed as a whole: filters stay set but don't apply while showing only bots. */}
          <span className="ml-2 inline-flex opacity-50">
            <Button
              type="button"
              variant={active ? 'secondary' : 'outline'}
              size="xs"
              aria-label={t('worktreeJumpPalette.filter.trigger', 'Filter results')}
              onKeyDown={handlePaletteButtonKeyDown}
              aria-disabled="true"
              aria-description={pausedReason}
              data-active={active ? 'true' : undefined}
              className="cursor-default"
              onClick={(event) => event.preventDefault()}
            >
              {triggerContent}
            </Button>
          </span>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6}>
          {pausedReason}
        </TooltipContent>
      </Tooltip>
    )
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant={active ? 'secondary' : 'outline'}
          size="xs"
          aria-label={t('worktreeJumpPalette.filter.trigger', 'Filter results')}
          data-active={active ? 'true' : undefined}
          onKeyDown={handlePaletteButtonKeyDown}
          className="ml-2"
        >
          {triggerContent}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={6}
        portalContainer={portalContainer}
        collisionBoundary={portalContainer ?? undefined}
        // Keep keys from ancestor cmdk.
        onKeyDown={(event) => event.stopPropagation()}
        onEscapeKeyDown={handleEscapeKeyDown}
        onCloseAutoFocus={handleCloseAutoFocus}
        className="popover-wheel-scroll w-[290px] p-0"
      >
        <Command shouldFilter={false} className="bg-transparent">
          {activeGroup == null ? (
            <CategoryRoot groups={groups} onOpenField={setActiveField} />
          ) : (
            <PaletteFilterFieldOptions
              group={activeGroup}
              canGoBack={groups.length > 1}
              optionQuery={optionQuery}
              onOptionQueryChange={setOptionQuery}
              onBack={goBackToRoot}
              onToggle={(id) =>
                onFilterChange(togglePaletteFilterValue(filter, activeGroup.field, id))
              }
              onClearField={() =>
                onFilterChange(clearPaletteFilterField(filter, activeGroup.field))
              }
              onSelectAllMatching={(ids) =>
                onFilterChange(addPaletteFilterValues(filter, activeGroup.field, ids))
              }
            />
          )}
        </Command>
        {active ? (
          <div className="flex items-center justify-between border-t border-border/55 px-3 py-2">
            <span className="text-[11px] text-muted-foreground">
              {t('worktreeJumpPalette.filter.activeCount', '{{value0}} active', {
                value0: selectionCount
              })}
            </span>
            <button
              type="button"
              onClick={() => onFilterChange(EMPTY_PALETTE_FILTER)}
              className="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <X className="size-3" aria-hidden="true" />
              {t('worktreeJumpPalette.filter.clearAll', 'Clear all')}
            </button>
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  )
}
