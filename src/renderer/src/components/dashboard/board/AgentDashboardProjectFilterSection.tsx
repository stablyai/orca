import { useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import {
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator
} from '@/components/ui/dropdown-menu'
import { HostListSearchField } from '@/components/host-picker/HostListSearchField'
import { useTranslate } from '@/i18n/use-translate'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '#shared/quick-open/quick-open-path-search'
import type { FilterOption } from './agent-dashboard-filter-options'
import { FilterOptionCount } from './FilterOptionCount'

const PROJECT_SEARCH_THRESHOLD = 10

export function AgentDashboardProjectFilterSection({
  projects,
  selectedIds,
  onToggle
}: {
  projects: FilterOption[]
  selectedIds: string[]
  onToggle: (id: string) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const rowsRef = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const [showAll, setShowAll] = useState(false)
  const [listedIds, setListedIds] = useState<ReadonlySet<string>>(new Set())
  const [revealOffered, setRevealOffered] = useState(false)

  if (projects.length === 0) {
    return null
  }

  const isListed = (option: FilterOption): boolean =>
    listedIds.has(option.id) || option.count > 0 || selectedIds.includes(option.id)
  const listed = projects.filter(isListed)
  // Rows only accumulate while the menu is open, so none vanishes under focus.
  if (listed.some((option) => !listedIds.has(option.id))) {
    setListedIds(new Set([...listedIds, ...listed.map((option) => option.id)]))
  }
  if (listed.length < projects.length && !revealOffered) {
    setRevealOffered(true)
  }

  const search = toComposedSearchQuery(foldSearchText(query.trim()))
  const searching = search.lower.length > 0
  const browsed = showAll ? projects : listed
  const shown = searching
    ? projects.filter((option) => includesComposedSearchText(foldSearchText(option.label), search))
    : browsed

  const revealAll = (): void => {
    const firstHidden = projects.findIndex((option) => !isListed(option))
    flushSync(() => setShowAll(true))
    // The activated row is gone now; continue from the first revealed project, or the last one.
    const rows = rowsRef.current
    const row = rows?.children[firstHidden] ?? rows?.lastElementChild
    if (row instanceof HTMLElement) {
      row.focus()
    }
  }

  return (
    <>
      <DropdownMenuLabel>{t('dashboardPopout.filters.project', 'Project')}</DropdownMenuLabel>
      {projects.length > PROJECT_SEARCH_THRESHOLD || query !== '' ? (
        <HostListSearchField
          value={query}
          onChange={setQuery}
          label={t('bots.new.searchProjects', 'Search projects…')}
          inMenu
        />
      ) : null}
      {/* Its own scroll area keeps the sections below reachable with hundreds of projects. */}
      <div ref={rowsRef} className="max-h-48 overflow-y-auto scrollbar-sleek">
        {shown.map((option) => (
          <DropdownMenuCheckboxItem
            key={option.id}
            checked={selectedIds.includes(option.id)}
            onCheckedChange={() => onToggle(option.id)}
            onSelect={(event) => event.preventDefault()}
          >
            <span className="truncate">{option.label}</span>
            <FilterOptionCount count={option.count} />
          </DropdownMenuCheckboxItem>
        ))}
      </div>
      {searching && shown.length === 0 ? (
        <div className="px-2.5 py-[5px] text-xs text-muted-foreground">
          {t('bots.new.noProjectsMatch', 'No matching projects')}
        </div>
      ) : null}
      {revealOffered && !showAll && !searching ? (
        <DropdownMenuItem
          onSelect={(event) => {
            event.preventDefault()
            revealAll()
          }}
          className="text-muted-foreground"
        >
          {t('dashboardPopout.filters.showAllProjects', 'Show all projects ({{total}})', {
            total: projects.length
          })}
        </DropdownMenuItem>
      ) : null}
      <DropdownMenuSeparator />
    </>
  )
}
