import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Server, X } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import RepoBadgeLabel from '@/components/repo/RepoBadgeLabel'
import { searchRepos } from '@/lib/workspace/catalog/repo-search'
import {
  addSidebarProjectFilterOption,
  removeSidebarProjectFilterOption,
  type SidebarProjectFilterOption
} from './sidebar-project-filter-options'
import { useTranslate } from '@/i18n/use-translate'

function projectCommandFilter(_value: string, search: string, keywords?: string[]): number {
  const query = search.trim().toLowerCase()
  if (!query) {
    return 1
  }

  const [displayName = '', path = ''] = keywords ?? []
  const displayNameIndex = displayName.toLowerCase().indexOf(query)
  if (displayNameIndex !== -1) {
    return 2 + 1 / (displayNameIndex + 1)
  }

  const pathIndex = path.toLowerCase().indexOf(query)
  if (pathIndex !== -1) {
    return 1 + 1 / (pathIndex + 1)
  }

  return 0
}

type SidebarProjectFilterPanelProps = {
  availableOptions: SidebarProjectFilterOption[]
  selectedOptions: SidebarProjectFilterOption[]
  hasRepoFilter: boolean
  filterRepoIds: readonly string[]
  setFilterRepoIds: (ids: string[]) => void
}

/** Mount search state with the submenu so reopening cannot inherit a stale query. */
export function SidebarProjectFilterPanel({
  availableOptions,
  selectedOptions,
  hasRepoFilter,
  filterRepoIds,
  setFilterRepoIds
}: SidebarProjectFilterPanelProps): React.JSX.Element {
  const t = useTranslate()
  const [query, setQuery] = useState('')
  const [highlightedProjectKey, setHighlightedProjectKey] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  // Defer focus one frame until Radix’s root trap yields to the submenu; commit-time autofocus gets pulled back.
  useEffect(() => {
    const frame = requestAnimationFrame(() => inputRef.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [])

  const handleSelectProject = useCallback(
    (option: SidebarProjectFilterOption) => {
      setFilterRepoIds(addSidebarProjectFilterOption(filterRepoIds, option))
      setQuery('')
    },
    [filterRepoIds, setFilterRepoIds]
  )

  const handleRemoveProject = useCallback(
    (option: SidebarProjectFilterOption) => {
      setFilterRepoIds(removeSidebarProjectFilterOption(filterRepoIds, option))
    },
    [filterRepoIds, setFilterRepoIds]
  )

  const handleInputKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>) => {
      // Keep search typing out of Radix menu typeahead.
      if (event.key === 'Backspace' && query === '' && selectedOptions.length > 0) {
        const lastOption = selectedOptions.at(-1)
        if (lastOption) {
          event.preventDefault()
          event.stopPropagation()
          handleRemoveProject(lastOption)
        }
        return
      }

      if (event.key === 'Enter') {
        const highlighted = availableOptions.find(
          (option) => option.projectKey === highlightedProjectKey
        )
        const bestRepo = searchRepos(
          availableOptions.map((option) => option.repo),
          query
        )[0]
        const option =
          highlighted ?? availableOptions.find((candidate) => candidate.repo === bestRepo)
        if (option) {
          event.preventDefault()
          event.stopPropagation()
          handleSelectProject(option)
        }
        return
      }

      // Leave ArrowLeft to Radix at the start of the field so keyboard users can return to the parent menu.
      if (event.key === 'ArrowLeft') {
        const { selectionStart, selectionEnd } = event.currentTarget
        const caretAtStart = selectionStart === 0 && selectionEnd === 0
        if (!caretAtStart) {
          event.stopPropagation()
        }
        return
      }

      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
        event.stopPropagation()
      }
    },
    [
      availableOptions,
      handleRemoveProject,
      handleSelectProject,
      highlightedProjectKey,
      query,
      selectedOptions
    ]
  )

  return (
    <Command
      filter={projectCommandFilter}
      onValueChange={setHighlightedProjectKey}
      className="bg-transparent"
    >
      <SelectedProjectPills
        selectedOptions={selectedOptions}
        onRemoveProject={handleRemoveProject}
      />
      <CommandInput
        ref={inputRef}
        placeholder={
          selectedOptions.length > 0
            ? t(
                'auto.components.sidebar.SidebarRepositoryFilterSection.5a273fbfce',
                'Add project...'
              )
            : t(
                'auto.components.sidebar.SidebarRepositoryFilterSection.83a820fa71',
                'Filter projects...'
              )
        }
        value={query}
        onValueChange={setQuery}
        onKeyDown={handleInputKeyDown}
        className="h-8 py-2 text-xs"
        wrapperClassName="mx-1 rounded-[7px] border border-border/70 px-2"
        iconClassName="h-3.5 w-3.5"
      />
      <CommandList className="max-h-48 py-1">
        <CommandEmpty className="py-4 text-[11px]">
          {hasRepoFilter
            ? t(
                'auto.components.sidebar.SidebarRepositoryFilterSection.bbbc6e8e3b',
                'No unselected projects match'
              )
            : t(
                'auto.components.sidebar.SidebarRepositoryFilterSection.4815c70605',
                'No projects match'
              )}
        </CommandEmpty>
        {availableOptions.map((option) => (
          <CommandItem
            key={option.projectKey}
            value={option.projectKey}
            keywords={[option.repo.displayName, option.repo.path]}
            onSelect={() => handleSelectProject(option)}
            className="mx-1 my-0.5 items-center gap-2 rounded-[7px] px-2 py-1 text-[12px] leading-5 font-medium data-[selected=true]:bg-black/8 dark:data-[selected=true]:bg-white/14"
          >
            <span className="inline-flex min-w-0 flex-1 items-center gap-1.5">
              <RepoBadgeLabel
                name={option.repo.displayName}
                color={option.repo.badgeColor}
                repo={option.repo}
                className="max-w-full"
              />
              {option.repo.connectionId && (
                <span className="shrink-0 inline-flex items-center gap-0.5 rounded bg-muted px-1 py-0.5 text-[9px] font-medium leading-none text-muted-foreground">
                  <Server className="size-2.5" />
                  {t('auto.components.sidebar.SidebarRepositoryFilterSection.2656053db4', 'SSH')}
                </span>
              )}
            </span>
          </CommandItem>
        ))}
      </CommandList>
    </Command>
  )
}

function SelectedProjectPills({
  selectedOptions,
  onRemoveProject
}: {
  selectedOptions: SidebarProjectFilterOption[]
  onRemoveProject: (option: SidebarProjectFilterOption) => void
}) {
  const t = useTranslate()
  if (selectedOptions.length === 0) {
    return null
  }

  return (
    <div className="scrollbar-sleek mx-1 mb-1 flex max-h-16 flex-wrap gap-1 overflow-y-auto rounded-[7px] border border-border/70 bg-muted/25 p-1">
      {selectedOptions.map((option) => (
        <Badge
          key={option.projectKey}
          variant="outline"
          className="h-5 max-w-full gap-1 border-border/70 bg-background px-1.5 py-0 text-[11px] font-medium"
        >
          <RepoBadgeLabel
            name={option.repo.displayName}
            color={option.repo.badgeColor}
            repo={option.repo}
            className="max-w-[8rem]"
          />
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={t(
              'auto.components.sidebar.SidebarRepositoryFilterSection.f10ca29601',
              'Remove {{value0}} filter',
              { value0: option.repo.displayName }
            )}
            className="-mr-1 size-4 rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onRemoveProject(option)}
          >
            <X className="size-2.5" strokeWidth={2.5} />
          </Button>
        </Badge>
      ))}
    </div>
  )
}
