import { useLinearIssueResult } from '@/lib/work-items/linear/linear-issue-committed-state'
import { getLinearSourceScope } from '@/store/slices/linear/linear-slice-scope'
import { defaultScopeSource } from '@/runtime/hosts/selection/default-creation-host'
import {
  mapLinearIssueRead,
  type LinearIssueLease
} from '@/store/slices/linear/linear-issue-read-lifecycle'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { getNewWorkspaceDialogEligibleRepos } from '../../../../../shared/new-workspace/new-workspace-dialog-repo'
import { normalizeDefaultWorktreeHostId } from '../../../../../shared/execution-host/default-worktree-host'
import { buildExecutionHostRegistry } from '../../../../../shared/execution-host/execution-host-registry'
import { indexExecutionHostsById } from '../../../../../shared/execution-host/managed-orcad-execution-host'
import { executionHostRouteId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-direct-copies'
import { resolveComposerActiveRepoId } from '@/lib/workspace/creation/new-workspace-composer-repo'
import { resolveWorkspaceCreationTarget } from '@/lib/workspace/creation/project-host-workspace-target'
import { lookupCmdJGitHubUrlWorkItem } from '@/lib/workspace/search/palette/cmd-j-github-url-lookup'
import { lookupLinearIssueUrl } from '@/lib/work-items/linear/linear-issue-url-lookup'
import {
  withResolvedCmdJGitHubPreview,
  type CmdJTaskSourceUrl,
  getCmdJTaskUrlCreatePreview
} from '@/lib/workspace/search/worktrees/worktree-palette-task-url-match'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import type { LinearIssue } from '../../../../../shared/linear/issue-types'

import {
  type TaskSourceContext,
  buildTaskSourceContextFromRepo
} from '../../../../../shared/work-items/task-source-context'
import type { WorktreePaletteRequestGuard } from '@/lib/workspace/search/worktrees/worktree-palette-create-action'

export type CmdJLinearIssuePreview = {
  query: string
  issue: LinearIssue | null
  loading: boolean
  initialRepoId: string | null
  sourceContext: TaskSourceContext | null
}

export type CmdJGitHubWorkItemPreview = {
  query: string
  item: GitHubWorkItem | null
  loading: boolean
  initialRepoId: string | null
  sourceContext: TaskSourceContext | null
}

/** The target New workspace would default to, used to scope task-link lookups to the same checkout. */
function getComposerDefaultWorkspaceTarget(state: ReturnType<typeof useAppStore.getState>) {
  const eligibleRepos = getNewWorkspaceDialogEligibleRepos(state.repos)
  const activeRepoId = resolveComposerActiveRepoId(
    state.repos,
    eligibleRepos,
    state.activeRepoId,
    state.runtimeEnvironments
  )
  const hostOptions = buildExecutionHostRegistry({
    repos: state.repos,
    settings: state.settings,
    hostSource: 'configured-only',
    sshTargetLabels: state.sshTargetLabels,
    sshConnectionStates: state.sshConnectionStates,
    runtimeEnvironments: state.runtimeEnvironments,
    runtimeStatusByEnvironmentId: readRuntimeStatuses()
  })
  const actionableHostIds = new Set(hostOptions.map((host) => host.id))
  const rawDefaultHostId = normalizeDefaultWorktreeHostId(state.settings?.defaultWorktreeHostId)
  const preferredHostId = rawDefaultHostId
    ? executionHostRouteId(indexExecutionHostsById(hostOptions), rawDefaultHostId)
    : null
  const resolution = resolveWorkspaceCreationTarget({
    eligibleRepos,
    projects: state.projects,
    projectHostSetups: state.projectHostSetups,
    activeRepoId,
    preferredHostId,
    activeHostId: state.activeWorkspaceExecutionHostId,
    focusedHostScope: state.workspaceHostScope,
    actionableHostIds
  })
  return resolution.status === 'ready' ? resolution.target : null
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
  const visible = openSession !== null
  const linearIssueUrlIntent = taskSourceUrl?.provider === 'linear' ? taskSourceUrl.intent : null
  const githubUrlLink = taskSourceUrl?.provider === 'github' ? taskSourceUrl.link : null
  const parsedTaskUrlCreatePreview = useMemo(
    () => (taskSourceUrl ? getCmdJTaskUrlCreatePreview(taskSourceUrl, t) : null),
    [taskSourceUrl, t]
  )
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
  const [githubWorkItemPreview, setGithubWorkItemPreview] =
    useState<CmdJGitHubWorkItemPreview | null>(null)
  const linearLookupRef = useRef<{
    query: string
    lease: LinearIssueLease<CmdJLinearIssuePreview>
  } | null>(null)
  const githubLookupRef = useRef<{
    query: string
    promise: Promise<CmdJGitHubWorkItemPreview>
  } | null>(null)
  const linearGenerationRef = useRef(0)
  const githubGenerationRef = useRef(0)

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

  useLayoutEffect(() => {
    const generation = ++githubGenerationRef.current
    githubLookupRef.current = null
    if (!openSession || !githubUrlLink) {
      setGithubWorkItemPreview(null)
      return
    }
    const state = useAppStore.getState()
    const target = getComposerDefaultWorkspaceTarget(state)
    const sourceContext = target
      ? buildTaskSourceContextFromRepo({
          provider: 'github',
          projectId: target.projectId,
          repo: target.repo,
          projectHostSetupId: target.projectHostSetupId
        })
      : null
    const pending: CmdJGitHubWorkItemPreview = {
      query: createWorktreeName,
      item: null,
      loading: true,
      initialRepoId: target?.repoId ?? null,
      sourceContext
    }
    setGithubWorkItemPreview(pending)
    const promise = lookupCmdJGitHubUrlWorkItem({
      link: githubUrlLink,
      repo: target?.repo ?? null,
      sourceContext,
      wakeWslDistro: true
    })
      .catch(() => null)
      .then((item): CmdJGitHubWorkItemPreview => ({ ...pending, item, loading: false }))
    githubLookupRef.current = { query: createWorktreeName, promise }
    void promise.then((preview) => {
      if (githubGenerationRef.current === generation) {
        setGithubWorkItemPreview(preview)
      }
    })
    return () => {
      if (githubGenerationRef.current === generation) {
        githubGenerationRef.current += 1
      }
    }
  }, [createWorktreeName, githubUrlLink, openSession])

  const currentLinearIssuePreview =
    linearIssuePreview?.query === createWorktreeName ? linearIssuePreview : null
  const currentGitHubWorkItemPreview =
    githubWorkItemPreview?.query === createWorktreeName ? githubWorkItemPreview : null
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
    linearIssueUrlIntent,
    githubUrlLink,
    taskUrlCreatePreview,
    currentLinearIssuePreview,
    currentGitHubWorkItemPreview,
    linearLookupRef,
    githubLookupRef,
    showLinearLoadingFeedback:
      currentLinearIssuePreview?.loading === true &&
      linearLoadingFeedbackQuery === currentLinearIssuePreview.query,
    createLookupGuard
  }
}

export type WorktreeJumpPaletteTaskUrl = ReturnType<typeof useWorktreeJumpPaletteTaskUrl>
