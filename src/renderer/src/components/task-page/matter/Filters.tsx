/** Local patch (item 188): Matter task page filter band (project picker + search + refresh). */
import { useRef } from 'react'
import { Search, X } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Input } from '@/components/ui/input'
import { RailPageRefreshButton } from '@/components/rail-page/RailPageHeader'
import { RailPageSearch } from '@/components/rail-page/RailPageSearch'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { TaskPageListBands, type TaskPageListBandsGroups } from '../ListBands'
import type { TaskPageGroups } from '../task-page-groups'

export function TaskPageMatterFilters({
  groups
}: {
  groups: Pick<TaskPageGroups, 'matterList'> & TaskPageListBandsGroups
}): React.JSX.Element | null {
  const t = useTranslate()
  const {
    issues,
    loading,
    searchInput,
    setSearchInput,
    setAppliedSearch,
    projectId,
    setProjectId,
    projects,
    refresh
  } = groups.matterList
  const inputRef = useRef<HTMLInputElement>(null)
  return (
    <TaskPageListBands
      groups={groups}
      scope={
        <Select
          value={projectId ?? 'all'}
          onValueChange={(value) => setProjectId(value === 'all' ? null : value)}
        >
          <SelectTrigger
            className="h-7 min-w-0 max-w-52 shrink"
            aria-label={t('taskProviders.matter.projectPicker', 'Matter project')}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">
              {t('taskProviders.matter.allProjects', 'All Matter projects')}
            </SelectItem>
            {projects.map((project) => (
              <SelectItem key={project.id} value={project.id}>
                {project.key ? `${project.key} ${project.title}` : project.title}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      }
      actions={
        <RailPageRefreshButton
          label={t('taskProviders.matter.refresh', 'Refresh Matter issues')}
          busy={loading}
          onRefresh={refresh}
        />
      }
      controls={
        <RailPageSearch inputRef={inputRef} hasValue={Boolean(searchInput)}>
          <div className="relative w-full min-w-0">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              ref={inputRef}
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  setAppliedSearch(searchInput.trim())
                  refresh()
                }
              }}
              placeholder={t('taskProviders.matter.searchPlaceholder', 'Search Matter issues')}
              aria-label={t('taskProviders.matter.searchLabel', 'Search Matter issues')}
              density="compact"
              surface="background"
              inset="leadingIcon"
              adornment={searchInput ? 'trailing' : 'shortcut'}
            />
            {searchInput ? (
              <button
                type="button"
                aria-label={t('auto.components.TaskPage.b797bdd7c3', 'Clear search')}
                onClick={() => {
                  setSearchInput('')
                  setAppliedSearch('')
                  refresh()
                }}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground transition hover:text-foreground"
              >
                <X className="size-4" />
              </button>
            ) : null}
          </div>
        </RailPageSearch>
      }
      notices={
        issues.length > 0 ? (
          <span className="text-xs text-muted-foreground">
            {t('taskProviders.matter.shownCount', '{{count}} shown', { count: issues.length })}
          </span>
        ) : null
      }
    />
  )
}
