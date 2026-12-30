import { useAppStateValue } from '@/store/retained-views/app-state-view'
import { useEffect, useRef } from 'react'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { findRepoForHost } from '@/store/repos/repo-host-identity'
import { useTranslate } from '@/i18n/use-translate'
import {
  branchRefLabel,
  branchRefLabels,
  probedDefaultBranchRef
} from '#shared/git/refs/branch-ref-label'
import { getRepoExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import { useBaseRefSearch } from './use-base-ref-search'
import { useWatchedBaseRefDefault } from './use-watched-base-ref-default'

type BaseRefPickerProps = {
  repoId: string
  hostId?: ExecutionHostId
  currentBaseRef?: string
  currentBaseRefFromReview?: boolean
  currentBaseRefFromWorktree?: boolean
  onSelect: (ref: string) => void
  onUsePrimary?: () => void
}

export function BaseRefPicker({
  repoId,
  hostId,
  currentBaseRef,
  currentBaseRefFromReview = false,
  currentBaseRefFromWorktree = false,
  onSelect,
  onUsePrimary
}: BaseRefPickerProps): React.JSX.Element {
  const t = useTranslate()
  // Resolve refs on the explicit host or the repo row’s owner.
  const ownerHostId = useAppStateValue((state) => {
    if (hostId) {
      return hostId
    }
    const repo = findRepoForHost(state.repos, repoId, { settings: state.settings })
    return repo ? getRepoExecutionHostId(repo) : null
  })
  const { defaultBaseRef, remoteCount } = useWatchedBaseRefDefault(ownerHostId, repoId)
  const search = useBaseRefSearch(ownerHostId, repoId)
  const baseRefResultsListRef = useRef<HTMLDivElement>(null)

  // Radix scroll-lock cancels list wheel events; scroll manually as CommandList does.
  useEffect(() => {
    const el = baseRefResultsListRef.current
    if (!el) {
      return
    }
    const onWheel = (event: WheelEvent): void => {
      if (el.scrollHeight <= el.clientHeight) {
        return
      }
      event.preventDefault()
      el.scrollTop += event.deltaY
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [search.results.length])

  const effectiveBaseRef = currentBaseRef ?? probedDefaultBranchRef(defaultBaseRef, search.results)
  const labels = branchRefLabels(search.results)
  const searchPlaceholder = t(
    'auto.components.settings.BaseRefPicker.7db7fb87e5',
    'Search branches by name...'
  )

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-sm font-medium text-foreground">
            {(effectiveBaseRef ? branchRefLabel(effectiveBaseRef) : null) ??
              t('auto.components.settings.BaseRefPicker.ee110e1830', 'No default base ref')}
          </div>
          <p className="text-xs text-muted-foreground">
            {currentBaseRefFromReview
              ? t(
                  'auto.components.settings.BaseRefPicker.followingReviewBase',
                  "Following this branch's PR or MR"
                )
              : currentBaseRef
                ? currentBaseRefFromWorktree
                  ? t('browser.newTab.thisWorkspace', 'This workspace')
                  : t('auto.components.settings.BaseRefPicker.2f3cda96f5', 'Pinned for this repo')
                : defaultBaseRef
                  ? t(
                      'auto.components.settings.BaseRefPicker.086ce7f369',
                      'Following primary branch ({{value0}})',
                      { value0: branchRefLabel(defaultBaseRef) }
                    )
                  : t(
                      'auto.components.settings.BaseRefPicker.9a14ec7400',
                      'Pick a base branch below'
                    )}
          </p>
          {/* Hint only with multiple known remotes; avoid assuming source names such as upstream. */}
          {remoteCount > 1 ? (
            // Static instructions need no aria-live; avoid repeat announcements on mount/repo changes.
            <p className="text-xs text-muted-foreground">
              {t(
                'auto.components.settings.BaseRefPicker.a5c16712c1',
                'Multiple remotes detected. Type a remote name (e.g.'
              )}{' '}
              <code>{t('auto.components.settings.BaseRefPicker.915ad97875', 'upstream')}</code>
              {t('auto.components.settings.BaseRefPicker.80f7c82303', ') or a full ref (e.g.')}{' '}
              <code>{t('auto.components.settings.BaseRefPicker.b468f46726', 'upstream/main')}</code>
              {t('auto.components.settings.BaseRefPicker.ade9a5bb03', ') to scope results.')}
            </p>
          ) : null}
        </div>
        {onUsePrimary && (
          <Button variant="outline" size="sm" onClick={onUsePrimary} disabled={!currentBaseRef}>
            {t('auto.components.settings.BaseRefPicker.773a5687a3', 'Use Primary')}
          </Button>
        )}
      </div>

      <Input
        value={search.query}
        onChange={(e) => search.setQuery(e.target.value)}
        aria-label={searchPlaceholder}
        placeholder={searchPlaceholder}
        className="max-w-md"
      />

      {search.searching ? (
        <p className="text-xs text-muted-foreground">
          {t('auto.components.settings.BaseRefPicker.a4a9372eb2', 'Searching branches...')}
        </p>
      ) : null}

      {!search.searching && search.asked ? (
        search.failed ? (
          <p role="alert" className="text-xs text-destructive">
            {t(
              'auto.components.right.sidebar.CreatePullRequest.branchDiscoveryFailed',
              'Branch discovery failed.'
            )}
          </p>
        ) : search.results.length > 0 ? (
          <div
            ref={baseRefResultsListRef}
            className="max-h-[min(12rem,40vh)] overflow-y-auto overflow-x-hidden rounded-md border border-border/50 scrollbar-sleek"
          >
            <div className="p-1">
              {search.results.map((ref) => (
                <button
                  key={ref}
                  aria-current={effectiveBaseRef === ref ? 'true' : undefined}
                  onClick={() => {
                    // Return to rest after selection so search results cannot imply the new pin is still pending.
                    search.clear()
                    onSelect(ref)
                  }}
                  className={`flex w-full items-center justify-between rounded-sm px-3 py-2 text-left text-sm transition-colors hover:bg-muted/60 ${
                    effectiveBaseRef === ref
                      ? 'bg-accent text-accent-foreground'
                      : 'text-foreground'
                  }`}
                >
                  <span className="truncate" title={labels.get(ref)}>
                    {labels.get(ref)}
                  </span>
                  {effectiveBaseRef === ref ? (
                    <span className="text-[10px] uppercase tracking-[0.18em]">
                      {t('auto.components.settings.BaseRefPicker.d166ff883d', 'Current')}
                    </span>
                  ) : null}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            {t('auto.components.settings.BaseRefPicker.1b8e54151f', 'No matching branches found.')}
          </p>
        )
      ) : null}
    </div>
  )
}
