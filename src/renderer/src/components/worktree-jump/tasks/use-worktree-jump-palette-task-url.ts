import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useAppStore } from '@/store/index'
import { getLinearSourceScope } from '@/store/slices/linear/linear-slice-scope'
import {
  mapLinearIssueRead,
  type LinearIssueLease
} from '@/store/slices/linear/linear-issue-read-lifecycle'
import { defaultScopeSource } from '@/runtime/hosts/selection/default-creation-host'
import { useLinearIssueResult } from '@/lib/work-items/linear/linear-issue-committed-state'
import { lookupLinearIssueUrl } from '@/lib/work-items/linear/linear-issue-url-lookup'
import type { LinearIssue } from '#shared/linear/issue-types'
import {
  type TaskSourceContext,
  buildTaskSourceContextFromRepo
} from '#shared/work-items/task-source-context'
import { useTranslate } from '@/i18n/use-translate'
import {
  withResolvedCmdJGitHubPreview,
  type CmdJTaskSourceUrl,
  getCmdJTaskUrlCreatePreview
} from '@/lib/workspace/search/worktrees/worktree-palette-task-url-match'
import type { WorktreePaletteRequestGuard } from '@/lib/workspace/search/worktrees/worktree-palette-create-action'
import { getComposerDefaultWorkspaceTarget } from './composer-default-workspace-target'
import { useGitHubTaskUrlPreview } from './use-github-task-url-preview'

type CmdJLinearIssuePreview = {
  query: string
  issue: LinearIssue | null
  loading: boolean
  initialRepoId: string | null
  sourceContext: TaskSourceContext | null
}

function useLinearTaskUrlPreview({
  openSession,
  createWorktreeName,
  linearIssueUrlIntent
}: {
  openSession: object | null
  createWorktreeName: string
  linearIssueUrlIntent: Extract<CmdJTaskSourceUrl, { provider: 'linear' }>['intent'] | null
}) {
  const visible = openSession !== null
  const creationTarget =
    visible && linearIssueUrlIntent
      ? getComposerDefaultWorkspaceTarget(useAppStore.getState())
      : null
  const linearSource =
    (creationTarget
      ? buildTaskSourceContextFromRepo({
          provider: 'linear',
          projectId: creationTarget.projectId,
          repo: creationTarget.repo,
          projectHostSetupId: creationTarget.projectHostSetupId
        })
      : null) ?? defaultScopeSource(useAppStore.getState().settings)
  const linearScopeKey = useAppStore(() => getLinearSourceScope(linearSource).contextKey)
  const linearResult = useLinearIssueResult<CmdJLinearIssuePreview | null>(
    JSON.stringify([linearScopeKey, visible, createWorktreeName, linearIssueUrlIntent]),
    null,
    getLinearSourceScope(linearSource)
  )
  const { read: consumeLinearRead } = linearResult
  const linearIssuePreview = linearResult.data
  const setLinearIssuePreview = linearResult.setData
  const linearLookupRef = useRef<{
    query: string
    lease: LinearIssueLease<CmdJLinearIssuePreview>
  } | null>(null)
  const linearGenerationRef = useRef(0)

  useLayoutEffect(() => {
    const generation = ++linearGenerationRef.current
    linearLookupRef.current = null
    if (!openSession || !linearIssueUrlIntent) {
      setLinearIssuePreview(null)
      return
    }
    const state = useAppStore.getState()
    const target = getComposerDefaultWorkspaceTarget(state)
    const sourceContext = target
      ? buildTaskSourceContextFromRepo({
          provider: 'linear',
          projectId: target.projectId,
          repo: target.repo,
          projectHostSetupId: target.projectHostSetupId
        })
      : null
    const pending: CmdJLinearIssuePreview = {
      query: createWorktreeName,
      issue: null,
      loading: true,
      initialRepoId: target?.repoId ?? null,
      sourceContext
    }
    setLinearIssuePreview(pending)
    const read = mapLinearIssueRead(
      lookupLinearIssueUrl({
        intent: linearIssueUrlIntent,
        knownStatus: state.linearStatus,
        sourceContext,
        fetchLinearIssue: state.fetchLinearIssue
      }),
      (issue): CmdJLinearIssuePreview => ({ ...pending, issue, loading: false }),
      (): CmdJLinearIssuePreview => ({ ...pending, issue: null, loading: false })
    )
    const lease = read.acquire(() => linearGenerationRef.current === generation)
    linearLookupRef.current = { query: createWorktreeName, lease }
    const update = () => {
      const view = lease.currentView()
      consumeLinearRead(lease, view, {
        data: view.kind === 'loading' ? { ...pending, issue: view.data?.issue ?? null } : view.data
      })
    }
    const unsubscribe = lease.subscribe(update)
    update()
    return () => {
      if (linearGenerationRef.current === generation) {
        linearGenerationRef.current += 1
      }
      unsubscribe()
      lease.release()
    }
  }, [
    createWorktreeName,
    linearIssueUrlIntent,
    openSession,
    linearScopeKey,
    consumeLinearRead,
    setLinearIssuePreview
  ])

  const currentLinearIssuePreview =
    linearIssuePreview?.query === createWorktreeName ? linearIssuePreview : null
  const [linearLoadingFeedbackQuery, setLinearLoadingFeedbackQuery] = useState<string | null>(null)
  useEffect(() => {
    if (!currentLinearIssuePreview?.loading) {
      setLinearLoadingFeedbackQuery(null)
      return
    }
    setLinearLoadingFeedbackQuery(null)
    const timer = window.setTimeout(
      () => setLinearLoadingFeedbackQuery(currentLinearIssuePreview.query),
      200
    )
    return () => window.clearTimeout(timer)
  }, [currentLinearIssuePreview?.loading, currentLinearIssuePreview?.query])

  return {
    currentLinearIssuePreview,
    linearLookupRef,
    showLinearLoadingFeedback:
      currentLinearIssuePreview?.loading === true &&
      linearLoadingFeedbackQuery === currentLinearIssuePreview.query
  }
}

export function useWorktreeJumpPaletteTaskUrl({
  openSession,
  createWorktreeName,
  taskSourceUrl,
  createLookupGuard
}: {
  openSession: object | null
  createWorktreeName: string
  taskSourceUrl: CmdJTaskSourceUrl | null
  createLookupGuard: WorktreePaletteRequestGuard
}) {
  const t = useTranslate()
  const linearIssueUrlIntent = taskSourceUrl?.provider === 'linear' ? taskSourceUrl.intent : null
  const githubUrlLink = taskSourceUrl?.provider === 'github' ? taskSourceUrl.link : null
  const parsedTaskUrlCreatePreview = useMemo(
    () => (taskSourceUrl ? getCmdJTaskUrlCreatePreview(taskSourceUrl, t) : null),
    [taskSourceUrl, t]
  )
  const { currentLinearIssuePreview, linearLookupRef, showLinearLoadingFeedback } =
    useLinearTaskUrlPreview({ openSession, createWorktreeName, linearIssueUrlIntent })
  const { currentGitHubWorkItemPreview, githubLookupRef } = useGitHubTaskUrlPreview({
    openSession,
    createWorktreeName,
    githubUrlLink
  })
  const taskUrlCreatePreview = useMemo(() => {
    if (!parsedTaskUrlCreatePreview) {
      return null
    }
    return withResolvedCmdJGitHubPreview(
      parsedTaskUrlCreatePreview,
      currentGitHubWorkItemPreview?.item?.title ?? null,
      currentGitHubWorkItemPreview?.loading === true
    )
  }, [currentGitHubWorkItemPreview, parsedTaskUrlCreatePreview])

  return {
    linearIssueUrlIntent,
    githubUrlLink,
    taskUrlCreatePreview,
    currentLinearIssuePreview,
    currentGitHubWorkItemPreview,
    linearLookupRef,
    githubLookupRef,
    showLinearLoadingFeedback,
    createLookupGuard
  }
}

export type WorktreeJumpPaletteTaskUrl = ReturnType<typeof useWorktreeJumpPaletteTaskUrl>
