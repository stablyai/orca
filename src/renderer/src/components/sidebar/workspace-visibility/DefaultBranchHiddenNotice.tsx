import { useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { getWorktreeHostIdentity } from '../../../../../shared/worktree/host-qualified-identity'
import { computeVisibleWorktrees } from '../worktree-list/listing/compute-visible-worktrees'
import { buildVisibleWorktreeOptionsFromState } from '../worktree-list/listing/visible-worktree-options-from-state'
import { showDefaultBranchWorkspaces } from './default-branch-visibility-actions'

type HiddenDefaultBranchInfo = {
  hidesSomething: boolean
  /** Shared stripped default branch name across hidden rows, or null to fall back to generic copy. */
  branchName: string | null
}

const NO_HIDDEN_DEFAULT_BRANCH: HiddenDefaultBranchInfo = {
  hidesSomething: false,
  branchName: null
}

function stripRefsHeads(branch: string | undefined): string {
  return (branch ?? '').replace(/^refs\/heads\//, '').trim()
}

let cachedResult: HiddenDefaultBranchInfo = NO_HIDDEN_DEFAULT_BRANCH

/** Uses the workspace list's real visibility predicate so the notice only appears when a default-branch row is actually hidden. */
export function selectHiddenDefaultBranch(
  state: AppState,
  statuses: RuntimeStatuses
): HiddenDefaultBranchInfo {
  const worktreesByRepo = selectWorktreesByRepo(state)
  const repoMap = getIndexedRepoMap(state.repos)
  const options = buildVisibleWorktreeOptionsFromState(state, statuses, repoMap)
  const withoutHide = computeVisibleWorktrees(worktreesByRepo, [], {
    ...options,
    hideDefaultBranchWorkspace: false
  })
  const withHide = computeVisibleWorktrees(worktreesByRepo, [], {
    ...options,
    hideDefaultBranchWorkspace: true
  })

  if (withoutHide.length === withHide.length) {
    cachedResult = NO_HIDDEN_DEFAULT_BRANCH
    return cachedResult
  }

  const shownIdentities = new Set(withHide.map(getWorktreeHostIdentity))
  let hidesSomething = false
  let sharedBranchName: string | null = null
  let mixedBranchNames = false

  for (const worktree of withoutHide) {
    if (shownIdentities.has(getWorktreeHostIdentity(worktree))) {
      continue
    }
    hidesSomething = true
    const name = stripRefsHeads(worktree.branch)
    if (!name) {
      mixedBranchNames = true
    } else if (sharedBranchName === null) {
      sharedBranchName = name
    } else if (sharedBranchName !== name) {
      mixedBranchNames = true
    }
  }

  const nextBranchName = hidesSomething && !mixedBranchNames ? sharedBranchName : null
  if (
    cachedResult.hidesSomething === hidesSomething &&
    cachedResult.branchName === nextBranchName
  ) {
    return cachedResult
  }
  cachedResult = hidesSomething
    ? { hidesSomething: true, branchName: nextBranchName }
    : NO_HIDDEN_DEFAULT_BRANCH
  return cachedResult
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

function focusNextSidebarControl(noticeEl: HTMLElement | null): void {
  if (!noticeEl) {
    return
  }
  const container =
    noticeEl.closest('aside, [data-sidebar-root], [data-testid="sidebar"]') ??
    noticeEl.parentElement
  if (!container) {
    return
  }
  const focusables = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
  const next = focusables.find(
    (el) =>
      !noticeEl.contains(el) &&
      Boolean(noticeEl.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)
  )
  if (next) {
    next.focus()
    return
  }
  const fallback = focusables.find((el) => !noticeEl.contains(el))
  fallback?.focus()
}

type NoticePhase = 'notice' | 'confirmed' | 'reopened' | 'dismissed'

function DefaultBranchHiddenNoticeRow({
  pendingFocusRef,
  onShow,
  onDismiss
}: {
  pendingFocusRef: React.MutableRefObject<'undo' | 'show' | null>
  onShow: () => void
  onDismiss: (noticeEl: HTMLElement | null) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const { hidesSomething, branchName } = useAppStoreWithHostStatuses(selectHiddenDefaultBranch)
  const sectionRef = useRef<HTMLElement | null>(null)
  const showButtonRef = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    if (pendingFocusRef.current === 'show' && hidesSomething) {
      pendingFocusRef.current = null
      showButtonRef.current?.focus()
    }
  }, [hidesSomething, pendingFocusRef])

  if (!hidesSomething) {
    return null
  }

  const dismissLabel = t('sidebar.defaultBranchHiddenNotice.dismiss', 'Dismiss')

  return (
    <section
      ref={sectionRef}
      aria-label={t(
        'sidebar.defaultBranchHiddenNotice.regionAriaLabel',
        'Default branch hidden notice'
      )}
      data-testid="default-branch-hidden-notice"
      className="mx-1 my-0.5 flex h-7 min-w-0 shrink-0 items-center gap-1.5 pl-[26px] pr-1.5 text-2xs text-muted-foreground"
    >
      {branchName ? (
        <span
          data-testid="default-branch-hidden-label"
          className="flex min-w-0 flex-1 items-baseline gap-[3px] leading-tight"
        >
          <span className="min-w-0 flex-[0_1_auto] truncate" title={branchName}>
            {branchName}
          </span>
          <span className="shrink-0 whitespace-nowrap">
            {t('sidebar.defaultBranchHiddenNotice.hiddenSuffix', 'hidden')}
          </span>
        </span>
      ) : (
        <span
          data-testid="default-branch-hidden-label"
          className="min-w-0 flex-1 truncate leading-tight"
        >
          {t('sidebar.defaultBranchHiddenNotice.defaultHidden', 'Default branch hidden')}
        </span>
      )}
      <span className="inline-flex shrink-0 items-center gap-1.5">
        <Button ref={showButtonRef} type="button" variant="outline" size="xs" onClick={onShow}>
          {t('sidebar.defaultBranchHiddenNotice.show', 'Show')}
        </Button>
        <Button
          type="button"
          variant="ghost-muted"
          size="icon-xs"
          aria-label={dismissLabel}
          title={dismissLabel}
          onClick={() => onDismiss(sectionRef.current)}
          className="shrink-0"
        >
          <X className="size-3.5" aria-hidden="true" />
        </Button>
      </span>
    </section>
  )
}

/** Explains the default hide once, with an inline Show button, Undo confirmation, and Dismiss. */
export function DefaultBranchHiddenNotice(): React.JSX.Element | null {
  const t = useTranslate()
  const persistedUIReady = useAppStore((s) => s.persistedUIReady)
  const hideDefaultBranchWorkspace = useAppStore((s) => s.hideDefaultBranchWorkspace)
  const seen = useAppStore((s) => s.defaultBranchHiddenNoticeSeen)

  const [phase, setPhase] = useState<NoticePhase>('notice')
  const undoButtonRef = useRef<HTMLButtonElement | null>(null)
  const pendingFocusRef = useRef<'undo' | 'show' | null>(null)

  const showConfirmation = persistedUIReady && phase === 'confirmed' && !hideDefaultBranchWorkspace
  const noticeEligible =
    persistedUIReady &&
    hideDefaultBranchWorkspace &&
    phase !== 'dismissed' &&
    (!seen || phase === 'reopened')

  useEffect(() => {
    if (pendingFocusRef.current === 'undo' && showConfirmation) {
      pendingFocusRef.current = null
      undoButtonRef.current?.focus()
    }
  }, [showConfirmation])

  const handleShow = (): void => {
    pendingFocusRef.current = 'undo'
    setPhase('confirmed')
    showDefaultBranchWorkspaces()
  }

  const handleUndo = (): void => {
    pendingFocusRef.current = 'show'
    setPhase('reopened')
    const store = useAppStore.getState()
    store.setHideDefaultBranchWorkspace(true)
    if (store.workspaceOptionsHint === 'default-branch-shown') {
      store.setWorkspaceOptionsHint(null)
    }
  }

  const handleDismiss = (noticeEl: HTMLElement | null): void => {
    focusNextSidebarControl(noticeEl)
    setPhase('dismissed')
    useAppStore.getState().markDefaultBranchHiddenNoticeSeen()
  }

  if (showConfirmation) {
    return (
      <div
        role="status"
        data-testid="default-branch-shown-confirmation"
        className="mx-1 mt-0.5 mb-1 flex min-w-0 shrink-0 items-center justify-between gap-1.5 whitespace-nowrap rounded-md border border-theme-accent/35 bg-theme-accent/14 px-1.5 py-1 text-2xs text-worktree-sidebar-foreground"
      >
        <span className="min-w-0 truncate">
          {t('sidebar.defaultBranchHiddenNotice.shownTitle', 'Showing default branch')}
        </span>
        <button
          ref={undoButtonRef}
          type="button"
          onClick={handleUndo}
          className="shrink-0 cursor-pointer rounded-sm px-0.5 text-2xs font-medium text-theme-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-theme-accent"
        >
          {t('sidebar.defaultBranchHiddenNotice.undo', 'Undo')}
        </button>
      </div>
    )
  }

  if (!noticeEligible) {
    return null
  }

  return (
    <DefaultBranchHiddenNoticeRow
      pendingFocusRef={pendingFocusRef}
      onShow={handleShow}
      onDismiss={handleDismiss}
    />
  )
}
