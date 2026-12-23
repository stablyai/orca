import { useRef, useState } from 'react'
import { Search, X } from 'lucide-react'
import type { TaskPageComposerActionsModel } from '../use-task-page-composer-actions'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Input } from '@/components/ui/input'
import { RailPageRefreshButton } from '@/components/rail-page/RailPageHeader'
import { RailPageSearch } from '@/components/rail-page/RailPageSearch'
import { RailPageFilterButton, RailPageViews } from '@/components/rail-page/RailPageToolbar'
import { getGitLabMRInvolvementFilters } from '@/components/task-page/task-page-localized-options'
import { shouldSuppressEnterSubmit } from '@/lib/workspace/creation/new-workspace-enter-guard'
import { TaskPageListBands } from '../ListBands'
import { TaskPageRepositoryScope } from '../RepositoryScope'
import { MultiSelectList } from '@/components/github/PRFilterPickers'
import {
  clearMetadataRequestStore,
  createMetadataRequestStore,
  loadMetadata
} from '@/lib/work-items/metadata/metadata-request-cache'
import { useMetadataListRequest } from '@/lib/work-items/metadata/useMetadataListRequest'
import { gitLabApiFor } from '@/runtime/repository-gitlab/gitlab-owner-api'
import {
  isGitLabLabelFilterName,
  isGitLabLabelFilter
} from '../../../../../shared/gitlab/gitlab-label-names'
import { getTaskPageRepoSourceContext } from '../../../lib/work-items/task-repo-source-context'
import { gitLabTaskRepoSelector } from './gitlab-task-repo-selector'

// Per project, so one project's failed lookup never pins another project's labels.
const gitLabLabelStore = createMetadataRequestStore<string[]>()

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

function LabelFilter({ model }: { model: TaskPageComposerActionsModel }): React.JSX.Element {
  const t = useTranslate()
  const { selectedRepos, unreachableTaskSourceHostIds, gitlabLabels, setGitlabLabels } = model
  const noLabels = t('auto.components.github.PRFilterSections.de26e2eb06', 'No labels')
  // Opening the picker is a user act: like the list, it may start one project's stopped WSL distro (E9).
  const wake = selectedRepos.length === 1 ? { wakeWslDistro: true } : {}
  // The lookup follows each repo's issue source, which the selector does not carry.
  const sources = selectedRepos
    .filter((repo) => {
      const hostId = getTaskPageRepoSourceContext(repo, 'gitlab')?.hostId
      return !(hostId && unreachableTaskSourceHostIds.has(hostId))
    })
    .map(
      (repo) =>
        [{ ...gitLabTaskRepoSelector(repo), ...wake }, repo.issueSourcePreference ?? null] as const
    )
  const cacheKey = sources.length > 0 ? JSON.stringify(sources) : null
  // The pick across projects lives only while the popover is open.
  const [selectionStore] = useState(createMetadataRequestStore<string[]>)
  const labels = useMetadataListRequest({
    cacheKey,
    store: selectionStore,
    errorFallback: noLabels,
    // Like GitHub's label filter, offer one project's labels: the first selected one that has any.
    load: async () => {
      let failure: unknown = new Error(noLabels)
      for (const source of sources) {
        const names = await loadMetadata(gitLabLabelStore, JSON.stringify(source), async () => {
          const found = await gitLabApiFor(source[0]).listLabels(source[0])
          // Main reports a failed lookup as no labels, so an empty answer is retried like a failure.
          if (found.length === 0) {
            throw new Error(noLabels)
          }
          return found
        }).catch((error: unknown) => {
          // A real failure, such as a stopped WSL distro, says more than "No labels".
          if (!(error instanceof Error && error.message === noLabels)) {
            failure = error
          }
          return []
        })
        if (names.length > 0) {
          return names
        }
      }
      throw failure
    }
  })
  const resolved = labels.resolvedKey === cacheKey
  const loaded = (resolved ? labels.data : []).filter(isGitLabLabelFilterName)
  // Applied labels stay listed, so they can be cleared after the project changes.
  const options = [...new Set([...gitlabLabels, ...loaded])]
  const [atSizeLimit, setAtSizeLimit] = useState(false)
  return (
    // Adds no width of its own, so the chips size the popover and long names truncate.
    <div className="w-0 min-w-full border-t border-border/60">
      <div className="px-3 pt-2 text-2xs text-muted-foreground">
        {t('auto.components.github.PRFilterSections.b1d9fdea08', 'Label')}
      </div>
      <MultiSelectList
        options={options.map((name) => ({ key: name, primary: name }))}
        selected={gitlabLabels}
        loading={labels.loading || (cacheKey !== null && !resolved && !labels.error)}
        error={labels.error}
        searchPlaceholder={t(
          'auto.components.github.PRFilterSections.filterLabels',
          'Filter labels...'
        )}
        emptyText={noLabels}
        onChange={(next) => {
          const fits = isGitLabLabelFilter(next)
          setAtSizeLimit(!fits)
          if (fits) {
            setGitlabLabels(next)
          }
        }}
      />
      <div role="status" className="px-3 text-2xs text-muted-foreground">
        {atSizeLimit ? (
          <p className="pb-2">
            {t(
              'auto.components.TaskPage.gitlabLabelSizeLimit',
              'That label would take the selection past its size limit.'
            )}
          </p>
        ) : null}
      </div>
    </div>
  )
}

export function TaskPageGitLabFilters({
  model
}: {
  model: TaskPageComposerActionsModel
}): React.JSX.Element | null {
  const t = useTranslate()
  const {
    gitLabIssueFilters,
    gitLabMRFilters,
    setGitlabFilter,
    gitlabLoading,
    setGitlabRefreshNonce,
    gitlabView,
    setGitlabView,
    gitlabTodosLoading,
    activeGitlabFilter,
    gitlabMRInvolvement,
    setGitlabMRInvolvement,
    gitlabSearchInput,
    setGitlabSearchInput,
    setAppliedGitlabSearch,
    gitlabLabels
  } = model
  const searchInputRef = useRef<HTMLInputElement>(null)
  const gitlabSearchLabel =
    gitlabView === 'issues'
      ? t('auto.components.TaskPage.gitlabSearchIssues', 'Search GitLab issues or #123')
      : t('auto.components.TaskPage.gitlabSearchMrs', 'Search GitLab merge requests')
  const refresh = (
    <RailPageRefreshButton
      label={
        gitlabView === 'todos'
          ? t('auto.components.TaskPage.c679af7ad9', 'Refresh My Todos')
          : t('auto.components.TaskPage.d4c2830063', 'Refresh GitLab work items')
      }
      busy={gitlabLoading || gitlabTodosLoading}
      onRefresh={() => {
        clearMetadataRequestStore(gitLabLabelStore)
        setGitlabRefreshNonce((n) => n + 1)
      }}
    />
  )
  const controls =
    gitlabView !== 'todos' ? (
      <Popover>
        <PopoverTrigger asChild>
          <RailPageFilterButton
            activeCount={
              Number(activeGitlabFilter !== 'opened') +
              Number(gitlabView === 'mrs' && gitlabMRInvolvement !== null) +
              Number(gitlabLabels.length > 0)
            }
          />
        </PopoverTrigger>
        <PopoverContent
          align="end"
          className="min-w-72 max-w-(--radix-popover-content-available-width)"
        >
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
                      setGitlabRefreshNonce((n) => n + 1)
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
                        setGitlabRefreshNonce((n) => n + 1)
                      }}
                    />
                  ))}
                </div>
              </>
            ) : null}
          </div>
          <LabelFilter model={model} />
        </PopoverContent>
      </Popover>
    ) : null
  const search = (
    <RailPageSearch inputRef={searchInputRef} hasValue={Boolean(gitlabSearchInput)}>
      <div className="relative w-full min-w-0">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          ref={searchInputRef}
          value={gitlabSearchInput}
          onChange={(e) => setGitlabSearchInput(e.target.value)}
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
            const trimmed = gitlabSearchInput.trim()
            setGitlabSearchInput(trimmed)
            setAppliedGitlabSearch(trimmed)
            setGitlabRefreshNonce((n) => n + 1)
          }}
          placeholder={t('auto.components.TaskPage.eec0c5c079', 'Search...')}
          aria-label={gitlabSearchLabel}
          maxLength={GITLAB_SEARCH_MAX_LENGTH}
          density="compact"
          surface="background"
          inset="leadingIcon"
          adornment={gitlabSearchInput ? 'trailing' : 'shortcut'}
        />
        {gitlabSearchInput ? (
          <button
            type="button"
            aria-label={t('auto.components.TaskPage.b797bdd7c3', 'Clear search')}
            onClick={() => {
              searchInputRef.current?.focus({ preventScroll: true })
              setGitlabSearchInput('')
              setAppliedGitlabSearch('')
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
      model={model}
      scope={<TaskPageRepositoryScope model={model} />}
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
        controls ? (
          <>
            {controls}
            {search}
          </>
        ) : null
      }
    />
  )
}
