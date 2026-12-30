import type { TaskPageGroups } from '../task-page-groups'
import { useRef } from 'react'
import { Search, X } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Input } from '@/components/ui/input'
import { RailPageRefreshButton } from '@/components/rail-page/RailPageHeader'
import { RailPageSearch } from '@/components/rail-page/RailPageSearch'
import { RailPageFilterButton, RailPageViews } from '@/components/rail-page/RailPageToolbar'
import { getGitLabMRInvolvementFilters } from '@/components/task-page/task-page-localized-options'
import { shouldSuppressEnterSubmit } from '@/lib/workspace/creation/new-workspace-enter-guard'
import { TaskPageListBands, type TaskPageListBandsGroups } from '../ListBands'
import { TaskPageRepositoryScope } from '../RepositoryScope'

// UTF-16 units of at most 3 UTF-8 bytes each, so a query never exceeds main's 2048-byte cap, which drops it.
const GITLAB_SEARCH_MAX_LENGTH = 512

function FilterChip({
  label,
  active,
  onSelect
}: {
  label: string
  active: boolean
  onSelect: () => void
}): React.JSX.Element {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onSelect}
      className={cn(
        'rounded-md border px-2 py-1 text-xs transition',
        active
          ? 'border-border/50 bg-foreground/90 text-background backdrop-blur-md'
          : 'border-border/50 bg-transparent text-foreground hover:bg-muted/50'
      )}
    >
      {label}
    </button>
  )
}

export function TaskPageGitLabFilters({
  groups
}: {
  groups: Pick<TaskPageGroups, 'repoScope' | 'gitlabTodoList' | 'gitlabPage' | 'gitlabList'> &
    TaskPageListBandsGroups
}): React.JSX.Element | null {
  const t = useTranslate()
  const { gitLabIssueFilters, gitLabMRFilters } = groups.listOptions
  const { gitlabTodosLoading, gitlabTodoSearch, setGitlabTodoSearch } = groups.gitlabTodoList
  const {
    setGitlabFilter,
    setGitlabReloads,
    gitlabView,
    setGitlabView,
    activeGitlabFilter,
    gitlabMRInvolvement,
    setGitlabMRInvolvement,
    gitlabSearchInput,
    setGitlabSearchInput,
    setAppliedGitlabSearch
  } = groups.gitlabPage
  const { gitlabLoading } = groups.gitlabList
  const searchInputRef = useRef<HTMLInputElement>(null)
  const isTodos = gitlabView === 'todos'
  const searchInput = isTodos ? gitlabTodoSearch : gitlabSearchInput
  const setSearchInput = isTodos ? setGitlabTodoSearch : setGitlabSearchInput
  const gitlabSearchLabel = isTodos
    ? t('auto.components.TaskPage.gitlabSearchTodos', 'Search My Todos')
    : gitlabView === 'issues'
      ? t('auto.components.TaskPage.gitlabSearchIssues', 'Search GitLab issues or #123')
      : t('auto.components.TaskPage.gitlabSearchMrs', 'Search GitLab merge requests')
  const refresh = (
    <RailPageRefreshButton
      label={
        isTodos
          ? t('auto.components.TaskPage.c679af7ad9', 'Refresh My Todos')
          : t('auto.components.TaskPage.d4c2830063', 'Refresh GitLab work items')
      }
      busy={gitlabLoading || gitlabTodosLoading}
      onRefresh={() => setGitlabReloads((n) => ({ ...n, user: n.user + 1 }))}
    />
  )
  const controls =
    gitlabView !== 'todos' ? (
      <Popover>
        <PopoverTrigger asChild>
          <RailPageFilterButton
            activeCount={
              Number(activeGitlabFilter !== 'opened') +
              Number(gitlabView === 'mrs' && gitlabMRInvolvement !== null)
            }
          />
        </PopoverTrigger>
        <PopoverContent align="end">
          <div className="flex flex-wrap items-center gap-2 p-2">
            <div className="flex flex-wrap gap-2">
              {(gitlabView === 'issues' ? gitLabIssueFilters : gitLabMRFilters).map(
                ({ id, label }) => (
                  <FilterChip
                    key={id}
                    label={label}
                    active={activeGitlabFilter === id}
                    onSelect={() => {
                      setGitlabFilter(id)
                      setGitlabReloads((n) => ({ ...n, user: n.user + 1 }))
                    }}
                  />
                )
              )}
            </div>
            {gitlabView === 'mrs' ? (
              <>
                <span aria-hidden className="h-4 w-px bg-border/60" />
                <div className="flex flex-wrap gap-2">
                  {getGitLabMRInvolvementFilters().map(({ id, label }) => (
                    <FilterChip
                      key={id ?? 'everyone'}
                      label={label}
                      active={gitlabMRInvolvement === id}
                      onSelect={() => {
                        setGitlabMRInvolvement(id)
                        setGitlabReloads((n) => ({ ...n, user: n.user + 1 }))
                      }}
                    />
                  ))}
                </div>
              </>
            ) : null}
          </div>
        </PopoverContent>
      </Popover>
    ) : null
  const search = (
    <RailPageSearch inputRef={searchInputRef} hasValue={Boolean(searchInput)}>
      <div className="relative w-full min-w-0">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          ref={searchInputRef}
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') {
              return
            }
            if (
              shouldSuppressEnterSubmit(
                { isComposing: e.nativeEvent.isComposing, shiftKey: e.shiftKey },
                false
              )
            ) {
              return
            }
            e.preventDefault()
            if (isTodos) {
              return
            }
            const trimmed = gitlabSearchInput.trim()
            setGitlabSearchInput(trimmed)
            setAppliedGitlabSearch(trimmed)
            setGitlabReloads((n) => ({ ...n, user: n.user + 1 }))
          }}
          placeholder={t('auto.components.TaskPage.eec0c5c079', 'Search...')}
          aria-label={gitlabSearchLabel}
          maxLength={GITLAB_SEARCH_MAX_LENGTH}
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
              searchInputRef.current?.focus({ preventScroll: true })
              setSearchInput('')
              if (!isTodos) {
                setAppliedGitlabSearch('')
              }
            }}
            className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground transition hover:text-foreground"
          >
            <X className="size-4" />
          </button>
        ) : null}
      </div>
    </RailPageSearch>
  )
  return (
    <TaskPageListBands
      groups={groups}
      scope={<TaskPageRepositoryScope groups={groups} />}
      views={
        <RailPageViews
          label={t('auto.components.TaskPage.11a828abf8', 'GitLab')}
          value={gitlabView}
          onValueChange={setGitlabView}
          onReselect={setGitlabView}
          items={[
            { value: 'issues', label: t('auto.components.TaskPage.gitlabViewIssues', 'Issues') },
            { value: 'mrs', label: t('auto.components.TaskPage.gitlabViewMrs', 'MRs') },
            { value: 'todos', label: t('auto.components.TaskPage.gitlabViewTodos', 'My Todos') }
          ]}
        />
      }
      actions={refresh}
      controls={
        <>
          {controls}
          {search}
        </>
      }
    />
  )
}
