import { useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { isFolderRepo } from '../../../../../shared/repository/repo-kind'
import { isRepoHidden } from '../../../../../shared/project/catalog/hidden-projects'
import { isDefaultBranchWorkspace } from '../../../../../shared/worktree/visibility/workspace-kinds'
import { resolveVisibleWorkspaceHostIds } from '../../../../../shared/workspace-view/workspace-host-visibility'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { showDefaultBranchWorkspaces } from './default-branch-visibility-actions'

type HiddenDefaultBranchInfo = {
  hidesSomething: boolean
  /** Shared stripped default branch name across hidden copies, or null to fall back to generic copy. */
  branchName: string | null
}

type HidesSomeInputs = readonly unknown[]
let hidesSomeCache: { inputs: HidesSomeInputs; result: HiddenDefaultBranchInfo } | null = null

const NO_HIDDEN_DEFAULT_BRANCH: HiddenDefaultBranchInfo = {
  hidesSomething: false,
  branchName: null
}

function stripRefsHeads(branch: string | undefined): string {
  return (branch ?? '').replace(/^refs\/heads\//, '').trim()
}

/** Reports whether a shown project copy (per host) hides its default branch, and its branch name when unambiguous. */
export function selectHiddenDefaultBranch(state: AppState): HiddenDefaultBranchInfo {
  const worktreesByRepo = selectWorktreesByRepo(state)
  const inputs: HidesSomeInputs = [
    state.repos,
    worktreesByRepo,
    state.visibleWorkspaceHostIds,
    state.workspaceHostScope
  ]
  if (hidesSomeCache && inputs.every((input, i) => input === hidesSomeCache?.inputs[i])) {
    return hidesSomeCache.result
  }
  const shownHosts = resolveVisibleWorkspaceHostIds(
    state.visibleWorkspaceHostIds,
    state.workspaceHostScope
  )
  let hidesSomething = false
  let sharedBranchName: string | null = null
  let mixedBranchNames = false

  for (const repo of state.repos) {
    if (isFolderRepo(repo) || isRepoHidden(repo)) {
      continue
    }
    const copies = new Map<string, { defaultBranches: string[]; others: number }>()
    for (const worktree of worktreesByRepo[repo.id] ?? []) {
      // A row without a host stamp is local-era data; local is its host.
      const hostId = worktree.hostId ?? LOCAL_EXECUTION_HOST_ID
      if (worktree.isArchived || (shownHosts && !shownHosts.includes(hostId))) {
        continue
      }
      const copy = copies.get(hostId) ?? { defaultBranches: [], others: 0 }
      if (isDefaultBranchWorkspace(worktree, repo)) {
        copy.defaultBranches.push(stripRefsHeads(worktree.branch))
      } else {
        copy.others += 1
      }
      copies.set(hostId, copy)
    }
    for (const copy of copies.values()) {
      if (copy.defaultBranches.length === 0 || copy.others === 0) {
        continue
      }
      hidesSomething = true
      for (const name of copy.defaultBranches) {
        if (!name) {
          mixedBranchNames = true
        } else if (sharedBranchName === null) {
          sharedBranchName = name
        } else if (sharedBranchName !== name) {
          mixedBranchNames = true
        }
      }
    }
  }

  const result: HiddenDefaultBranchInfo = hidesSomething
    ? { hidesSomething: true, branchName: mixedBranchNames ? null : sharedBranchName }
    : NO_HIDDEN_DEFAULT_BRANCH
  hidesSomeCache = { inputs, result }
  return result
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

/** Explains the default hide once, with an inline Show button, Undo confirmation, and Dismiss. */
export function DefaultBranchHiddenNotice(): React.JSX.Element | null {
  const t = useTranslate()
  const persistedUIReady = useAppStore((s) => s.persistedUIReady)
  const hideDefaultBranchWorkspace = useAppStore((s) => s.hideDefaultBranchWorkspace)
  const seen = useAppStore((s) => s.defaultBranchHiddenNoticeSeen)
  const { hidesSomething, branchName } = useAppStore(selectHiddenDefaultBranch)

  const [phase, setPhase] = useState<NoticePhase>('notice')
  const sectionRef = useRef<HTMLElement | null>(null)
  const showButtonRef = useRef<HTMLButtonElement | null>(null)
  const undoButtonRef = useRef<HTMLButtonElement | null>(null)
  const pendingFocusRef = useRef<'undo' | 'show' | null>(null)

  const showConfirmation = persistedUIReady && phase === 'confirmed' && !hideDefaultBranchWorkspace
  const showNotice =
    persistedUIReady &&
    hidesSomething &&
    hideDefaultBranchWorkspace &&
    phase !== 'dismissed' &&
    (!seen || phase === 'reopened')

  useEffect(() => {
    if (pendingFocusRef.current === 'undo' && showConfirmation) {
      pendingFocusRef.current = null
      undoButtonRef.current?.focus()
    } else if (pendingFocusRef.current === 'show' && showNotice) {
      pendingFocusRef.current = null
      showButtonRef.current?.focus()
    }
  }, [showConfirmation, showNotice])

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

  const handleDismiss = (): void => {
    focusNextSidebarControl(sectionRef.current)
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

  if (!showNotice) {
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
        <Button ref={showButtonRef} type="button" variant="outline" size="xs" onClick={handleShow}>
          {t('sidebar.defaultBranchHiddenNotice.show', 'Show')}
        </Button>
        <Button
          type="button"
          variant="ghost-muted"
          size="icon-xs"
          aria-label={dismissLabel}
          title={dismissLabel}
          onClick={handleDismiss}
          className="shrink-0"
        >
          <X className="size-3.5" aria-hidden="true" />
        </Button>
      </span>
    </section>
  )
}
