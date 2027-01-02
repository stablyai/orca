import { useState } from 'react'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '#shared/quick-open/quick-open-path-search'
import {
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
  DropdownMenuLabel
} from '@/components/ui/dropdown-menu'
import { MenuSearchField } from '@/components/ui/MenuSearchField'
import { useTranslate } from '@/i18n/use-translate'
import type { projectOptions } from './agent-dashboard-filter-options'
import { FilterOptionCount } from './FilterOptionCount'

// Eight standard menu rows fit above the workspace and review filters without scrolling.
const INLINE_PROJECT_LIMIT = 8

export function DashboardProjectFilter({
  projects,
  selected,
  onToggle
}: {
  projects: ReturnType<typeof projectOptions>
  selected: readonly string[]
  onToggle: (id: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [query, setQuery] = useState('')
  const [showAll, setShowAll] = useState(false)
  // Keep focus on an unchecked empty project until the menu closes.
  const [retained, setRetained] = useState(() => new Set<string>())
  const searchable = projects.length > INLINE_PROJECT_LIMIT || query !== ''
  const checked = new Set(selected)
  const compact = searchable
    ? projects.filter(({ count, id }) => count > 0 || checked.has(id) || retained.has(id))
    : projects
  const search = toComposedSearchQuery(foldSearchText(query.trim()))
  const shown = search.lower
    ? projects.filter((project) =>
        includesComposedSearchText(foldSearchText(project.label), search)
      )
    : showAll
      ? projects
      : compact

  return (
    <>
      {searchable ? (
        <MenuSearchField
          label={t('dashboardPopout.filters.searchProjects', 'Search projects…')}
          value={query}
          onChange={setQuery}
        />
      ) : null}
      <div className="max-h-52 overflow-y-auto scrollbar-sleek">
        {shown.map((project) => (
          <DropdownMenuCheckboxItem
            key={project.id}
            checked={checked.has(project.id)}
            onCheckedChange={(next) => {
              if (!next && project.count === 0) {
                setRetained((ids) => new Set(ids).add(project.id))
              }
              onToggle(project.id)
            }}
            onSelect={(event) => event.preventDefault()}
          >
            <span className="truncate">{project.label}</span>
            <FilterOptionCount count={project.count} />
          </DropdownMenuCheckboxItem>
        ))}
        {search.lower && shown.length === 0 ? (
          <DropdownMenuLabel>
            {t('dashboardPopout.filters.noProjectsMatch', 'No matching projects')}
          </DropdownMenuLabel>
        ) : null}
      </div>
      {!search.lower && compact.length < projects.length ? (
        <DropdownMenuItem
          onSelect={(event) => {
            event.preventDefault()
            setShowAll(!showAll)
          }}
        >
          {showAll
            ? t('dashboardPopout.filters.fewerProjects', 'Show fewer projects')
            : t('dashboardPopout.filters.allProjects', 'Show all projects')}
        </DropdownMenuItem>
      ) : null}
    </>
  )
}
