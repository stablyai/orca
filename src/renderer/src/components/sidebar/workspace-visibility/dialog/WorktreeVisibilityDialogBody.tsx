import React, { useMemo, useRef, useState } from 'react'
import { Search } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import type {
  CustomWorktreeVisibilitySource,
  Repo,
  WorktreeVisibilityDefaults
} from '../../../../../../shared/repository/repo-types'
import type {
  DetectedWorktree,
  DetectedWorktreeListResult
} from '../../../../../../shared/worktree/types'
import {
  getHiddenImportableExternalWorktrees,
  getVisibleNonOrcaWorktrees
} from '../../../../../../shared/worktree/visibility/external-worktree-inbox'
import type { WorktreeVisibilitySourceRow } from '../sources/worktree-visibility-source-rows'
import {
  WorktreeVisibilitySourceAddForm,
  type WorktreeVisibilitySourceAddResult
} from '../sources/WorktreeVisibilitySourceAddForm'
import {
  buildWorktreeVisibilityListItems,
  buildWorktreeVisibilitySourceModel,
  freezeWorktreeVisibilitySourceOrder
} from './worktree-visibility-list-model'
import { WorktreeVisibilityGroupedList } from './WorktreeVisibilityGroupedList'
import { openGlobalWorktreeVisibilitySettings } from './open-global-worktree-visibility-settings'

const EMPTY_WORKTREES: readonly DetectedWorktree[] = []
const EMPTY_DEFAULTS: WorktreeVisibilityDefaults = {}
// Below this many hidden rows the whole list fits in view, so search only adds weight.
const SEARCH_MIN_HIDDEN = 10

type Props = {
  repo: Repo
  detected: DetectedWorktreeListResult | undefined
  visibilityDefaults: WorktreeVisibilityDefaults | undefined
  removableSourceIds: ReadonlySet<string>
  listState: 'checking' | 'ready' | 'failed'
  busyPath: string | null
  /** A write or scan is running: switches, Show and Add wait. */
  busy: boolean
  actionError: string | undefined
  onShow: (worktreePath: string) => void
  onToggle: (source: WorktreeVisibilitySourceRow, enabled: boolean) => void
  onUseGlobal: (source: WorktreeVisibilitySourceRow) => void
  onAdd: (rootPath: string) => Promise<WorktreeVisibilitySourceAddResult>
  onAddSourceDraftChange: (dirty: boolean) => void
  onRemove: (source: CustomWorktreeVisibilitySource) => void
  onRetry: () => void
}

/** Mounted only while the dialog is open, so search and the source order reset on every open. */
export function WorktreeVisibilityDialogBody({
  repo,
  detected,
  visibilityDefaults = EMPTY_DEFAULTS,
  removableSourceIds,
  listState,
  busyPath,
  busy,
  actionError,
  onShow,
  onToggle,
  onUseGlobal,
  onAdd,
  onAddSourceDraftChange,
  onRemove,
  onRetry
}: Props): React.JSX.Element {
  const t = useTranslate()
  const [query, setQuery] = useState('')
  const [frozenOrder, setFrozenOrder] = useState<string[] | null>(null)
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const worktrees = detected?.authoritative ? detected.worktrees : EMPTY_WORKTREES
  const model = useMemo(
    () =>
      buildWorktreeVisibilitySourceModel(repo, worktrees, visibilityDefaults, removableSourceIds),
    [removableSourceIds, repo, visibilityDefaults, worktrees]
  )
  const hidden = useMemo(() => getHiddenImportableExternalWorktrees(detected), [detected])
  // Order is fixed at the first authoritative scan: a switch must not jump away from the pointer.
  if (frozenOrder === null && listState === 'ready') {
    setFrozenOrder(
      freezeWorktreeVisibilitySourceOrder(model.sources, new Set(hidden.map(model.sourceKeyOf)))
    )
  }
  const items = useMemo(
    () => buildWorktreeVisibilityListItems({ repo, model, hidden, query, frozenOrder }),
    [frozenOrder, hidden, model, query, repo]
  )
  const searching = query.trim().length > 0
  const noMatches = searching && !items.some((item) => item.kind === 'worktree')
  const noneFound =
    listState === 'ready' && hidden.length + getVisibleNonOrcaWorktrees(detected).length === 0

  return (
    <>
      <div className="flex min-w-0 items-baseline gap-2 px-5 pt-4 pr-12">
        <DialogTitle className="shrink-0">
          {t('auto.components.sidebar.WorktreeVisibilityDialog.83a5ba8dd1', 'Non-Orca worktrees')}
        </DialogTitle>
        <DialogDescription className="min-w-0">
          <span className="block truncate">
            {repo.displayName}
            {' · '}
            <span aria-live="polite">
              {listState === 'checking'
                ? t('auto.components.sidebar.WorktreeVisibilityDialog.a3f19c07d2', 'Checking…')
                : t(
                    'auto.components.sidebar.WorktreeVisibilityDialog.hiddenCount',
                    '{{count}} hidden',
                    {
                      count: hidden.length
                    }
                  )}
            </span>
          </span>
        </DialogDescription>
      </div>
      {/* Why the query clause: a filter must stay clearable after Show drops the count below the threshold. */}
      {hidden.length >= SEARCH_MIN_HIDDEN || query !== '' ? (
        <div className="relative mx-5 mt-3">
          <Search className="pointer-events-none absolute top-2 left-2.5 size-3.5 text-muted-foreground" />
          <Input
            ref={searchRef}
            type="search"
            className="h-8 pl-8 text-xs"
            value={query}
            aria-label={t(
              'auto.components.sidebar.WorktreeVisibilityDialog.search',
              'Search hidden worktrees'
            )}
            placeholder={t(
              'auto.components.sidebar.WorktreeVisibilityDialog.searchHiddenPlaceholder',
              'Search {{count}} worktrees…',
              { count: hidden.length, defaultValue_one: 'Search {{count}} worktree…' }
            )}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') {
                event.preventDefault()
                scrollElement?.querySelector<HTMLElement>('[data-row-key][tabindex="0"]')?.focus()
              }
            }}
          />
        </div>
      ) : (
        <div className="h-2" />
      )}
      <div
        ref={setScrollElement}
        className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto px-5 pb-1"
      >
        {listState === 'failed' ? (
          <div role="alert" className="flex min-h-8 items-center gap-3 pt-1.5">
            <p className="min-w-0 flex-1 text-xs text-destructive">
              {t(
                'auto.components.sidebar.WorktreeVisibilityDialog.b8d24e61f5',
                "Could not list this repo's worktrees."
              )}
            </p>
            <Button type="button" variant="ghost-muted" size="xs" disabled={busy} onClick={onRetry}>
              {t('auto.components.sidebar.WorktreeVisibilityDialog.c5e70a93b1', 'Try again')}
            </Button>
          </div>
        ) : null}
        {noneFound || noMatches ? (
          <p className="pt-2 pb-1 text-xs text-muted-foreground">
            {noMatches
              ? t(
                  'auto.components.sidebar.WorktreeVisibilityDialog.noMatches',
                  'No matching worktrees'
                )
              : t(
                  'auto.components.sidebar.WorktreeVisibilityDialog.noneFound',
                  'No non-Orca worktrees found'
                )}
          </p>
        ) : null}
        <WorktreeVisibilityGroupedList
          items={items}
          query={query}
          scrollElement={scrollElement}
          busyPath={busyPath}
          disabled={busy}
          onShow={onShow}
          onToggle={onToggle}
          onUseGlobal={onUseGlobal}
          onRemove={onRemove}
          onOpenGlobalSettings={openGlobalWorktreeVisibilitySettings}
          onExitTop={() => searchRef.current?.focus()}
        />
      </div>
      {actionError ? (
        <p className="px-5 pt-1.5 text-xs text-destructive" role="alert">
          {actionError}
        </p>
      ) : null}
      <div className="flex min-w-0 justify-end px-5 pt-1.5 pb-3">
        <WorktreeVisibilitySourceAddForm
          footer
          disabled={busy}
          onAdd={onAdd}
          onDraftChange={onAddSourceDraftChange}
        />
      </div>
    </>
  )
}
