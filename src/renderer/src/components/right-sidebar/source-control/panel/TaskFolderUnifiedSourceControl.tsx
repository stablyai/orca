import { useCallback, useMemo, useState } from 'react'
import { useStore } from 'zustand'
import { AlertTriangle, GitCommitHorizontal, GitPullRequest, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import type { TaskFolderMemberCheckout } from '../../../../../../shared/project/task-folder/task-folder-types'
import type { MultiRepoRepositoryStatus } from '../../../../../../shared/project/source-control/multi-repo-source-control-types'
import { openSystemHttpLink } from '@/lib/browser/navigation/http-link-routing'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { TaskFolderPrStatusBadge } from './TaskFolderPrStatusBadge'
import { TaskFolderRepoCard } from './TaskFolderRepoCard'
import { TaskFolderRepoFilterBar } from './TaskFolderRepoFilterBar'
import { TaskFolderStatusError } from './TaskFolderStatusError'
import { useTaskFolderStatus } from './use-task-folder-status'
import {
  canPublishMember,
  taskFolderReviewSession,
  taskFolderReviewPlan,
  useAnchorRetryClearsFailure
} from './task-folder-review-session'
import { useSourceControlSectionActive } from './worktree-scope'
import {
  recordActionFailure,
  repoActionFailure,
  type TaskFolderRepoActionFailure
} from './task-folder-action-failure'
import { TaskFolderSelectionSummary } from './TaskFolderSelectionSummary'
import { TaskFolderRecoveryNotice, type TaskFolderRecoveryAi } from './TaskFolderRecoveryNotice'
import {
  commitTaskFolderMember,
  pushTaskFolderMember,
  type TaskFolderSourceControlRoute
} from '@/runtime/source-control/git/runtime-task-folder-client'

type TaskFolderUnifiedSourceControlProps = {
  route: TaskFolderSourceControlRoute
  taskFolderId?: string
  taskFolderRoot: string
  members: readonly TaskFolderMemberCheckout[]
  anchorCheckoutPath: string
  anchorContent: React.ReactNode
  /** The anchor checkout's own commit or remote action is running. */
  anchorActionInFlight?: boolean
  recoveryAi?: TaskFolderRecoveryAi
}

export function TaskFolderUnifiedSourceControl({
  route,
  taskFolderId,
  taskFolderRoot,
  members,
  anchorCheckoutPath,
  anchorContent,
  anchorActionInFlight = false,
  recoveryAi
}: TaskFolderUnifiedSourceControlProps): React.JSX.Element {
  const t = useTranslate()
  const session = useMemo(
    () => taskFolderReviewSession(route, taskFolderId ?? taskFolderRoot),
    [route, taskFolderId, taskFolderRoot]
  )
  const { scope: savedScope, drafts, excluded, omitted, running, actionFailure } = useStore(session)
  const scope = members.some(
    (member) => member.kind === 'git' && member.checkoutPath === savedScope
  )
    ? savedScope
    : 'all'
  const [diffRefresh, setDiffRefresh] = useState(0)
  useAnchorRetryClearsFailure(session, anchorCheckoutPath, anchorActionInFlight)
  const active = useSourceControlSectionActive()
  const { snapshot, failure, loadStatus, refreshing } = useTaskFolderStatus(
    route,
    taskFolderRoot,
    members,
    active && !running
  )
  const {
    repositories,
    batch,
    targets,
    stagedOnly,
    plan,
    fileCount,
    legacy,
    warning,
    fingerprint
  } = useMemo(
    () => taskFolderReviewPlan(members, snapshot, { scope, excluded, omitted }, t),
    [members, snapshot, scope, excluded, omitted, t]
  )
  const blocked = Boolean(running || failure || !snapshot || refreshing || legacy)
  const draft = drafts[scope]
  const message = draft?.message ?? ''
  const needsReview = Boolean(snapshot && message && draft.reviewed !== fingerprint)
  const [pendingDiffs, setPendingDiffs] = useState<Record<string, string>>({})
  const onDiffPending = useCallback((root: string, file: string, pending: boolean) => {
    setPendingDiffs((prev) => {
      const next = { ...prev }
      if (pending) {
        next[root] = file
      } else {
        delete next[root]
      }
      return next
    })
  }, [])
  const previewPending = plan.some(({ repo, paths }) => paths.includes(pendingDiffs[repo.rootPath]))
  const commitDisabled =
    previewPending || blocked || !!warning || needsReview || !message.trim() || !plan.length
  const pushTargets = targets.filter(canPublishMember)
  const pushDisabled =
    blocked || !!warning || !pushTargets.length || pushTargets.length !== targets.length
  const commitPlaceholder = t('sourceControl.multiRepo.commitPlaceholder', 'Commit message')
  const reviewedDraft = message ? draft.reviewed : fingerprint
  const updateMessage = (value: string, reviewed = reviewedDraft): void =>
    session.setState((prev) => ({
      drafts: { ...prev.drafts, [scope]: { message: value, reviewed } }
    }))
  const togglePath = (root: string, path: string): void =>
    session.setState((prev) => {
      const paths = new Set(prev.omitted[root])
      if (!paths.delete(path)) {
        paths.add(path)
      }
      return { omitted: { ...prev.omitted, [root]: paths } }
    })

  const run = async (
    action: 'commit' | 'push',
    single?: MultiRepoRepositoryStatus
  ): Promise<void> => {
    if (blocked || session.getState().running) {
      return
    }
    if (single ? !canPublishMember(single) : action === 'commit' ? commitDisabled : pushDisabled) {
      return
    }
    const committing = action === 'commit'
    const jobs = committing
      ? plan
      : (single ? [single] : pushTargets).map((repo) => ({ repo, paths: [] }))
    session.setState({ running: action, actionFailure: null })
    const succeeded: string[] = []
    const errors: TaskFolderRepoActionFailure[] = []
    const execute = async (): Promise<void> => {
      for (const { repo, paths } of jobs) {
        try {
          if (committing) {
            const result = await commitTaskFolderMember(route, {
              memberRootPath: repo.rootPath,
              message: message.trim(),
              stageAllIfIndexEmpty: !stagedOnly,
              expectedStatus: repo.statusToken,
              ...(!stagedOnly ? { selectedPaths: paths } : {})
            })
            succeeded.push(`${repo.displayName} (${result.commitHash})`)
          } else {
            const result = await pushTaskFolderMember(route, repo.rootPath, repo.statusToken)
            succeeded.push(`${repo.displayName} → ${result.remote}/${result.branch}`)
            if (result.compareUrl) {
              await openSystemHttpLink(result.compareUrl)
            }
          }
        } catch (error) {
          const changes = committing
            ? repo.changes.filter((change) => paths.includes(change.path))
            : repo.changes
          errors.push(repoActionFailure(repo, changes, readIpcErrorDetail(error) ?? String(error)))
        }
      }
      if (succeeded.length) {
        if (committing && !errors.length) {
          updateMessage('')
        }
        toast.success(
          committing
            ? t('sourceControl.multiRepo.batchCommitted', 'Committed {{summary}}', {
                summary: succeeded.join(', ')
              })
            : t('sourceControl.multiRepo.batchPushed', 'Pushed {{repos}}', {
                repos: succeeded.join(', ')
              })
        )
      }
      if (errors.length) {
        const actionFailure = { action, commitMessage: message.trim(), repositories: errors }
        // The tab may have changed mid-run, or the PR badge pushed another repo; keep it visible.
        session.setState((prev) => recordActionFailure(prev.scope, actionFailure))
      }
    }
    await execute().finally(() => {
      // Re-enable the mounted observer even if a different panel started the action.
      session.setState({ running: null })
    })
  }

  const onAnchor = scope === anchorCheckoutPath && targets.length > 0 && !targets[0]?.error
  const recoveryNotice = (
    <TaskFolderRecoveryNotice
      failure={actionFailure}
      scope={scope}
      taskFolderRoot={taskFolderRoot}
      recoveryAi={recoveryAi}
      className={onAnchor ? 'px-3 pb-2' : undefined}
    />
  )

  if (anchorContent && failure && snapshot === null) {
    return (
      <>
        <TaskFolderStatusError route={route} failure={failure} inline />
        <Button
          variant="link"
          size="xs-tight"
          className="self-start mx-2"
          disabled={refreshing}
          onClick={loadStatus}
        >
          {t('sourceControl.multiRepo.refresh', 'Refresh repositories')}
        </Button>
        {anchorContent}
      </>
    )
  }

  return (
    <div className="flex min-w-0 flex-1 flex-col @container">
      <TaskFolderRepoFilterBar
        repositories={repositories}
        totalChanges={snapshot?.totalChangedFiles ?? 0}
        selectedRepoRoot={scope}
        onSelectRepoRoot={(next) => session.setState({ scope: next })}
        onRefresh={() => {
          setDiffRefresh((current) => current + 1)
          loadStatus()
        }}
        refreshing={refreshing || !!running}
        rightSlot={
          <TaskFolderPrStatusBadge
            route={route}
            repositories={repositories}
            members={members}
            onPushAndPr={
              blocked
                ? undefined
                : (root) => {
                    const repo = repositories.find((item) => item.rootPath === root)
                    if (repo) {
                      void run('push', repo)
                    }
                  }
            }
          />
        }
      />
      {failure ? <TaskFolderStatusError route={route} failure={failure} /> : null}
      {onAnchor ? (
        <>
          {recoveryNotice}
          {anchorContent}
        </>
      ) : (
        <>
          <div className="space-y-2 border-b border-border/60 px-3 py-2.5">
            <Input
              density="compact"
              value={message}
              onChange={(event) => updateMessage(event.target.value)}
              onKeyDown={(event) => {
                if (
                  event.key === 'Enter' &&
                  !event.shiftKey &&
                  !event.altKey &&
                  !event.repeat &&
                  !event.nativeEvent.isComposing
                ) {
                  event.preventDefault()
                  void run('commit')
                }
              }}
              aria-label={commitPlaceholder}
              placeholder={commitPlaceholder}
              disabled={!!running || !!failure || !snapshot}
            />
            <div className="grid grid-cols-2 gap-1.5">
              <Button
                type="button"
                variant="composer-primary"
                size="xs-tight"
                className="min-w-0 w-full"
                disabled={commitDisabled}
                onClick={() => void run('commit')}
              >
                {running === 'commit' ? (
                  <Loader2 className="size-3 motion-safe:animate-spin" />
                ) : (
                  <GitCommitHorizontal className="hidden size-3.5 @min-[280px]:block" />
                )}
                <span className="truncate">
                  {batch
                    ? t('sourceControl.multiRepo.batchCommit', 'Commit ({{count}})', {
                        count: plan.length
                      })
                    : t('sourceControl.multiRepo.commit', 'Commit')}
                </span>
              </Button>
              <Button
                type="button"
                variant="outline"
                size="xs-tight"
                className="min-w-0 w-full"
                disabled={pushDisabled}
                onClick={() => void run('push')}
              >
                {running === 'push' ? (
                  <Loader2 className="size-3 motion-safe:animate-spin" />
                ) : (
                  <GitPullRequest className="hidden size-3 @min-[280px]:block" />
                )}
                <span className="truncate">
                  {batch
                    ? t('sourceControl.multiRepo.batchPushPr', 'Push & PR ({{count}})', {
                        count: pushTargets.length
                      })
                    : t('sourceControl.multiRepo.pushPr', 'Push & PR')}
                </span>
              </Button>
            </div>
            {recoveryNotice}
            {warning ? (
              <div
                role="status"
                className="flex items-start gap-1.5 rounded-md bg-status-warning-background p-2 text-2xs text-foreground"
              >
                <AlertTriangle className="size-3.5 shrink-0 text-status-warning" />
                {warning}
              </div>
            ) : null}
            {needsReview && !warning && (
              <div
                role="status"
                className="space-y-1 rounded-md bg-status-warning-background p-2 text-2xs text-foreground"
              >
                <p>
                  {t(
                    'sourceControl.multiRepo.changedDraft',
                    'The files or branches changed. Review the selection before committing.'
                  )}
                </p>
                <Button
                  type="button"
                  variant="outline"
                  size="xs-tight"
                  disabled={blocked || previewPending}
                  onClick={() => updateMessage(message, fingerprint)}
                >
                  {t('sourceControl.multiRepo.reviewed', 'Confirm selection')}
                </Button>
              </div>
            )}
            {snapshot && (
              <TaskFolderSelectionSummary
                stagedOnly={stagedOnly}
                fileCount={fileCount}
                included={batch ? targets.length : null}
                total={repositories.length}
                disabled={!!running}
                onIncludeAll={() => session.setState({ excluded: {} })}
              />
            )}
          </div>
          <div className="divide-y divide-border/60">
            {(batch ? repositories : targets).map((repo) => (
              <TaskFolderRepoCard
                key={repo.rootPath}
                route={route}
                repo={repo}
                showIncludeToggle={batch}
                included={!batch || !excluded[repo.rootPath]}
                onToggleInclude={() =>
                  session.setState((prev) => ({
                    excluded: { ...prev.excluded, [repo.rootPath]: !prev.excluded[repo.rootPath] }
                  }))
                }
                defaultExpanded={!batch || repo.changes.length > 0 || !!repo.error}
                pushDisabled={blocked || !canPublishMember(repo)}
                onDiffPending={onDiffPending}
                onPushAndPr={() => void run('push', repo)}
                diffRefresh={diffRefresh}
                selectionDisabled={!!running}
                stagedOnly={stagedOnly}
                omitted={omitted[repo.rootPath]}
                onTogglePath={(path) => togglePath(repo.rootPath, path)}
              />
            ))}
          </div>
        </>
      )}
    </div>
  )
}
