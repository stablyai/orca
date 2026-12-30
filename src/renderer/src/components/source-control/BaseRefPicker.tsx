import { useAppStateViewActive, useAppStateValue } from '@/store/retained-views/app-state-view'
import { useEffect, useRef, useState } from 'react'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { findRepoForHost } from '@/store/repos/repo-host-identity'
import {
  searchRuntimeRepoBaseRefs,
  watchRuntimeRepoBaseRefDefault
} from '@/runtime/source-control/references/runtime-repo-client'
import { isRuntimeRepoRefSearchQueryWithinLimit } from '@/runtime/source-control/references/runtime-repo-search-bounds'
import { useTranslate } from '@/i18n/use-translate'
import {
  branchRefLabel,
  branchRefLabels,
  probedDefaultBranchRef
} from '../../../../shared/git/refs/branch-ref-label'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'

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
  const viewActive = useAppStateViewActive()
  const ownerHostId = useAppStateValue((state) => {
    if (hostId) {
      return hostId
    }
    const repo = findRepoForHost(state.repos, repoId, { settings: state.settings })
    return repo ? getRepoExecutionHostId(repo) : null
  })
  // Leave unknown defaults null; origin/main may not exist.
  const [defaultBaseRef, setDefaultBaseRef] = useState<string | null>(null)
  // Suppress multi-remote hints until a reliable count arrives; zero also represents failure.
  const [remoteCount, setRemoteCount] = useState<number>(0)
  const [baseRefQuery, setBaseRefQuery] = useState('')
  const [baseRefResults, setBaseRefResults] = useState<string[]>([])
  const [isSearchingBaseRefs, setIsSearchingBaseRefs] = useState(false)
  const [failedSearchKey, setFailedSearchKey] = useState<string | null>(null)
  const baseRefResultsListRef = useRef<HTMLDivElement>(null)
  const trimmedQuery = baseRefQuery.trim()
  const currentSearchKey = ownerHostId ? `${ownerHostId}\0${repoId}\0${trimmedQuery}` : null
  const baseRefSearchFailed = currentSearchKey !== null && failedSearchKey === currentSearchKey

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
  }, [baseRefResults.length])

  useEffect(() => {
    setBaseRefQuery('')
    setBaseRefResults([])
    // Drop the previous repo’s default before loading so its Following label cannot describe the new repo.
    setDefaultBaseRef(null)
    setRemoteCount(0)
  }, [ownerHostId, repoId])

  useEffect(() => {
    if (!viewActive || !ownerHostId) {
      return
    }
    return watchRuntimeRepoBaseRefDefault(ownerHostId, repoId, {
      onResult: (result) => {
        setDefaultBaseRef(result.defaultBaseRef)
        setRemoteCount(result.remoteCount)
      },
      onError: (err) => {
        console.error('[BaseRefPicker] getBaseRefDefault failed', err)
        setDefaultBaseRef(null)
        setRemoteCount(0)
      }
    })
  }, [ownerHostId, repoId, viewActive])

  useEffect(() => {
    if (!viewActive) {
      return
    }
    if (!isRuntimeRepoRefSearchQueryWithinLimit(baseRefQuery)) {
      setBaseRefResults([])
      setFailedSearchKey(null)
      setIsSearchingBaseRefs(false)
      return
    }
    if (trimmedQuery.length < 2 || !ownerHostId || !currentSearchKey) {
      setBaseRefResults([])
      setFailedSearchKey(null)
      setIsSearchingBaseRefs(false)
      return
    }

    let stale = false
    setIsSearchingBaseRefs(true)
    setFailedSearchKey(null)

    const timer = window.setTimeout(() => {
      void searchRuntimeRepoBaseRefs(ownerHostId, repoId, trimmedQuery, 20)
        .then((results) => {
          if (!stale) {
            setBaseRefResults(results)
            setFailedSearchKey(null)
          }
        })
        .catch((err) => {
          if (!stale) {
            console.error('[BaseRefPicker] searchBaseRefs failed', err)
            setBaseRefResults([])
            setFailedSearchKey(currentSearchKey)
          }
        })
        .finally(() => {
          if (!stale) {
            setIsSearchingBaseRefs(false)
          }
        })
    }, 200)

    return () => {
      stale = true
      window.clearTimeout(timer)
    }
  }, [baseRefQuery, currentSearchKey, ownerHostId, repoId, trimmedQuery, viewActive])

  const effectiveBaseRef = currentBaseRef ?? probedDefaultBranchRef(defaultBaseRef, baseRefResults)
  const labels = branchRefLabels(baseRefResults)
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
        value={baseRefQuery}
        onChange={(e) => setBaseRefQuery(e.target.value)}
        aria-label={searchPlaceholder}
        placeholder={searchPlaceholder}
        className="max-w-md"
      />

      {isSearchingBaseRefs ? (
        <p className="text-xs text-muted-foreground">
          {t('auto.components.settings.BaseRefPicker.a4a9372eb2', 'Searching branches...')}
        </p>
      ) : null}

      {!isSearchingBaseRefs && trimmedQuery.length >= 2 ? (
        baseRefSearchFailed ? (
          <p role="alert" className="text-xs text-destructive">
            {t(
              'auto.components.right.sidebar.CreatePullRequest.branchDiscoveryFailed',
              'Branch discovery failed.'
            )}
          </p>
        ) : baseRefResults.length > 0 ? (
          <div
            ref={baseRefResultsListRef}
            className="max-h-[min(12rem,40vh)] overflow-y-auto overflow-x-hidden rounded-md border border-border/50 scrollbar-sleek"
          >
            <div className="p-1">
              {baseRefResults.map((ref) => (
                <button
                  key={ref}
                  aria-current={effectiveBaseRef === ref ? 'true' : undefined}
                  onClick={() => {
                    // Return to rest after selection so search results cannot imply the new pin is still pending.
                    setBaseRefQuery('')
                    setBaseRefResults([])
                    setFailedSearchKey(null)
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
