import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  ExternalLink,
  FolderPlus,
  GitBranchPlus,
  Star,
  Undo2,
  X
} from 'lucide-react'
import { cn } from '../../../lib/class-names'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import {
  requestReopenClosedTab,
  workspaceLeftForWelcome
} from '@/components/terminal/tab-lifecycle/reopen-closed-workspace-tab'
import { useHasClosedTabToReopen } from '@/components/terminal/tab-lifecycle/use-has-closed-tab-to-reopen'
import { isGitRepoKind } from '../../../../../shared/repository/repo-kind'
import type { Repo } from '../../../../../shared/repository/repo-types'
import {
  dismissPreflightIssue,
  githubProjectKeys,
  isPreflightIssueDismissed
} from './landing-preflight-dismissal'
import { useShortcutKeyDetails } from '@/lib/keyboard/useShortcutLabel'
import { useMountedRef } from '@/hooks/useMountedRef'
import { NewWorkspaceComposerModal } from '@/components/new-workspace/composer/new-workspace-composer-modal-preload'
import { useTranslate } from '@/i18n/use-translate'
import { hasGitHubBackedProject, type PreflightIssue } from './landing-preflight-issues'
import { useLandingPreflightRuntime } from './landing-preflight-runtime'
import { useLandingOrcaStarState, type LandingStarState } from './landing-github-star-state'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { openProjectWindowCreateComposer } from '@/lib/workspace/creation/project-window-create-target'
import { isProjectWindow } from '@/lib/workspace/ownership/window-ownership-client'
import {
  LANDING_ACTION_BUTTON_CLASS,
  LandingBrand,
  LandingShortcutList,
  type LandingShortcutItem
} from './landing-layout'
import { appStoreActions } from '@/store/actions'

// Do not deep-link to /stargazers: GitHub 404s that page for users without repo write access.
const ORCA_GITHUB_URL = 'https://github.com/stablyai/orca'

type StarButtonProps = {
  hasRepos: boolean
  state: LandingStarState
  setState: React.Dispatch<React.SetStateAction<LandingStarState>>
}

function GitHubStarButton({
  hasRepos,
  state,
  setState
}: StarButtonProps): React.JSX.Element | null {
  const t = useTranslate()
  const [menuOpen, setMenuOpen] = useState(false)
  const wrapperRef = useRef<HTMLDivElement | null>(null)
  const mountedRef = useMountedRef()

  useEffect(() => {
    if (!menuOpen) {
      return
    }
    const onDocClick = (e: MouseEvent): void => {
      if (!wrapperRef.current?.contains(e.target as Node)) {
        setMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', onDocClick)
    return () => document.removeEventListener('mousedown', onDocClick)
  }, [menuOpen])

  const handleClick = async (): Promise<void> => {
    if (state === 'starred') {
      setMenuOpen((v) => !v)
      return
    }
    if (state === 'web-fallback') {
      await window.api.shell.openUrl(ORCA_GITHUB_URL)
      return
    }
    if (state !== 'not-starred') {
      return
    }
    setState('starred')
    const ok = await window.api.gh.starOrca('landing')
    if (!ok) {
      if (mountedRef.current) {
        setState('web-fallback')
      }
      return
    }
    // Starring anywhere must complete the nag so later thresholds cannot prompt again.
    await window.api.starNag.complete()
  }

  if (state === 'hidden' || (state === 'starred' && hasRepos)) {
    return null
  }

  return (
    <div ref={wrapperRef} className="relative inline-block min-w-0 max-w-full">
      <button
        className={cn(
          'inline-flex max-w-full items-center gap-2 rounded-full @max-xs:gap-1 @max-xs:px-2 border px-4 py-1.5 text-[13px] font-medium transition-all duration-300',
          state === 'loading' && 'pointer-events-none opacity-0',
          state !== 'starred' &&
            'cursor-pointer border-amber-500/60 text-amber-700 hover:border-amber-500/80 hover:bg-amber-400/10 dark:border-amber-400/30 dark:text-amber-300/90 dark:hover:border-amber-400/50 dark:hover:bg-amber-400/[0.08]',
          state === 'starred' &&
            'cursor-pointer border-amber-500/50 bg-amber-400/10 text-amber-700 dark:border-amber-400/25 dark:bg-amber-400/[0.06] dark:text-amber-400/60'
        )}
        onClick={handleClick}
        onContextMenu={(event) => {
          if (state === 'starred') {
            event.preventDefault()
            setMenuOpen(true)
          }
        }}
        disabled={state === 'loading'}
      >
        {state === 'web-fallback' ? (
          <ExternalLink className="size-3.5 text-amber-600 transition-all duration-300 dark:text-amber-400/80" />
        ) : (
          <Star
            className={cn(
              'size-3.5 transition-all duration-300',
              state === 'starred'
                ? 'fill-amber-500/70 text-amber-500/70 dark:fill-amber-400/60 dark:text-amber-400/60'
                : 'text-amber-600 dark:text-amber-400/80'
            )}
          />
        )}
        {state === 'starred'
          ? t('auto.components.Landing.ec43b38ba7', 'Starred on GitHub')
          : state === 'web-fallback'
            ? t('auto.components.Landing.157bb5ecbb', 'Open GitHub')
            : t('auto.components.Landing.0d0ace8861', 'Star on GitHub')}
      </button>
      {state === 'starred' && menuOpen && (
        <div className="absolute right-0 bottom-[calc(100%+4px)] z-10 min-w-[100px] rounded-md border border-border bg-popover py-1 shadow-floating">
          <button
            className="w-full px-3 py-1.5 text-left text-[13px] text-foreground hover:bg-muted"
            onClick={() => {
              setMenuOpen(false)
              setState('hidden')
            }}
          >
            {t('auto.components.Landing.c1cf168479', 'Hide')}
          </button>
        </div>
      )}
    </div>
  )
}

function dismissedPreflightIssueIds(issues: PreflightIssue[], repos: readonly Repo[]): Set<string> {
  return new Set(
    issues
      .filter((issue) => issue.dismissible && isPreflightIssueDismissed(issue.id, repos))
      .map((issue) => issue.id)
  )
}

function PreflightBanner({
  issues,
  repos
}: {
  issues: PreflightIssue[]
  repos: readonly Repo[]
}): React.JSX.Element | null {
  const t = useTranslate()
  // Recheck dismissals when the GitHub project set changes so expired nudges can reappear.
  const githubKey = githubProjectKeys(repos).join('|')
  const [dismissed, setDismissed] = useState<Set<string>>(() =>
    dismissedPreflightIssueIds(issues, repos)
  )

  // Reseed only when GitHub projects change; issues identity is stable and would reset transient dismissals each render.
  const reseedDismissed = useEffectEvent(() =>
    setDismissed(dismissedPreflightIssueIds(issues, repos))
  )
  useEffect(() => {
    reseedDismissed()
  }, [githubKey])

  const visibleIssues = issues.filter((issue) => !dismissed.has(issue.id))
  if (visibleIssues.length === 0) {
    return null
  }

  const dismiss = (issue: PreflightIssue): void => {
    dismissPreflightIssue(issue.id, repos)
    setDismissed((prev) => new Set(prev).add(issue.id))
  }

  return (
    // Keep setup nudges narrow and muted; the styleguide reserves warning/error framing for actual problems.
    <div className="w-full max-w-sm space-y-1.5 rounded-lg border border-border bg-muted/40 p-3 @max-xs:p-2">
      {visibleIssues.map((issue) => (
        <div
          key={issue.id}
          className="flex items-start gap-3 rounded-md px-1 py-1.5 first:pt-0 last:pb-0 @max-xs:grid @max-xs:grid-cols-[1fr_auto] @max-xs:gap-1"
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-500/70" />
          <div className="min-w-0 flex-1 space-y-0.5 @max-xs:col-span-2 @max-xs:row-start-2">
            <p className="text-[13px] font-medium leading-snug text-foreground">{issue.title}</p>
            <p className="text-xs leading-snug text-muted-foreground">{issue.description}</p>
            <button
              className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-primary underline-offset-4 hover:underline cursor-pointer"
              onClick={(event) => openAppHttpLink(issue.fixUrl, { event })}
            >
              {issue.fixLabel}
              <ExternalLink className="size-3" />
            </button>
          </div>
          {issue.dismissible && (
            <button
              className="-mr-1 -mt-0.5 shrink-0 rounded p-1 text-muted-foreground/70 transition-colors hover:bg-accent hover:text-foreground cursor-pointer"
              onClick={() => dismiss(issue)}
              aria-label={t('auto.components.Landing.preflightDismiss', 'Dismiss')}
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>
      ))}
    </div>
  )
}

export default function Landing(): React.JSX.Element {
  const t = useTranslate()
  const repos = useAppStoreKey('repos')
  const openModal = appStoreActions.openModal

  const createActionLabel =
    repos.length > 0 && repos.every((repo) => isGitRepoKind(repo))
      ? t('auto.components.NewWorkspaceComposerModal.createWorktree', 'Create worktree')
      : t('auto.components.NewWorkspaceComposerModal.createWorkspace', 'Create workspace')
  const moveUpLabel = t('auto.components.Landing.moveUpWorkspace', 'Move up workspace')
  const moveDownLabel = t('auto.components.Landing.moveDownWorkspace', 'Move down workspace')
  const hasProjects = repos.length > 0
  const hasGitHubProject = useMemo(() => hasGitHubBackedProject(repos), [repos])
  const showGitHubSupportFooter = repos.length === 0 || hasGitHubProject

  // Probe the active execution host, including remote runtimes.
  const { preflightIssues } = useLandingPreflightRuntime()
  const [starState, setStarState] = useLandingOrcaStarState()

  const createWorktreeShortcut = useShortcutKeyDetails('workspace.create')
  const previousWorktreeShortcut = useShortcutKeyDetails('worktree.navigateUp')
  const nextWorktreeShortcut = useShortcutKeyDetails('worktree.navigateDown')
  const reopenTabShortcut = useShortcutKeyDetails('tab.reopenClosed')
  const reopenTabLabel = t('keybindings.title.tabReopenClosed', 'Reopen closed tab')
  const leftWorktreeId = useAppStoreFields(
    ['worktreeNavHistory', 'worktreeNavHistoryIndex'],
    workspaceLeftForWelcome
  )
  const canReopenTab = useHasClosedTabToReopen(leftWorktreeId)
  const shortcuts = useMemo<LandingShortcutItem[]>(() => {
    return [
      ...(canReopenTab
        ? [{ id: 'reopen-tab', shortcut: reopenTabShortcut, action: reopenTabLabel }]
        : []),
      { id: 'create', shortcut: createWorktreeShortcut, action: createActionLabel },
      { id: 'up', shortcut: previousWorktreeShortcut, action: moveUpLabel },
      { id: 'down', shortcut: nextWorktreeShortcut, action: moveDownLabel }
    ]
  }, [
    canReopenTab,
    reopenTabLabel,
    reopenTabShortcut,
    createActionLabel,
    moveUpLabel,
    moveDownLabel,
    createWorktreeShortcut,
    nextWorktreeShortcut,
    previousWorktreeShortcut
  ])

  const projectScoped = isProjectWindow()
  const handleCreateWorkspace = (): void => {
    if (projectScoped && openProjectWindowCreateComposer('unknown')) {
      return
    }
    openModal('new-workspace-composer', { telemetrySource: 'unknown' })
  }

  return (
    <div className="absolute inset-0 @container grid grid-cols-1 grid-rows-[1fr_auto_1fr] justify-items-center scrollbar-sleek overflow-auto bg-background wrap-anywhere">
      <div className="row-start-2 w-full min-w-0 max-w-lg px-6 @max-xs:px-2">
        <div className="flex flex-col items-center gap-4 py-8 @max-xs:gap-3 @max-xs:py-4">
          <LandingBrand />

          {preflightIssues.length > 0 && <PreflightBanner issues={preflightIssues} repos={repos} />}

          <p className="text-sm text-muted-foreground text-center">
            {hasProjects
              ? t(
                  'auto.components.Landing.9c00bd4adf',
                  'Select a workspace from the sidebar to begin.'
                )
              : t('auto.components.Landing.cd21242762', 'Add a project to get started.')}
          </p>

          <div className="flex max-w-full flex-wrap items-center justify-center gap-2.5 @max-xs:w-full @max-xs:flex-col">
            {!projectScoped && (
              <button className={LANDING_ACTION_BUTTON_CLASS} onClick={() => openModal('add-repo')}>
                <FolderPlus className="size-3.5" />
                {t('auto.components.Landing.f9eaa9e12d', 'Add project')}
              </button>
            )}

            <button
              className={LANDING_ACTION_BUTTON_CLASS}
              onClick={handleCreateWorkspace}
              onPointerEnter={NewWorkspaceComposerModal.preload}
              onFocus={NewWorkspaceComposerModal.preload}
            >
              <GitBranchPlus className="size-3.5" />
              {createActionLabel}
            </button>

            {canReopenTab && (
              <button
                className={LANDING_ACTION_BUTTON_CLASS}
                onClick={() => requestReopenClosedTab(null)}
              >
                <Undo2 className="size-3.5" />
                {reopenTabLabel}
              </button>
            )}
          </div>

          <LandingShortcutList shortcuts={shortcuts} />
        </div>
      </div>

      {showGitHubSupportFooter && (
        <div className="row-start-3 flex min-w-0 max-w-full items-end justify-center pb-6 @max-xs:px-2">
          <GitHubStarButton hasRepos={repos.length > 0} state={starState} setState={setStarState} />
        </div>
      )}
    </div>
  )
}
