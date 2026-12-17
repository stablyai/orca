import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'
import type { GitHubPRMergeMethod } from '../../../../../../shared/github/pull-requests/pull-request-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { TaskSourceContext } from '../../../../../../shared/work-items/task-source-context'
import React, { useMemo, useRef, useState } from 'react'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { useAppStore } from '@/store/index'
import { useShallow } from '@/store/shallow'
import { getGitHubRepoRoutingTarget } from '@/lib/work-items/github/github-source-runtime-context'
import { useTranslate } from '@/i18n/use-translate'
import {
  getPullRequestMergeConfirmationTitle,
  getPullRequestMergeMethodLabel
} from '@/components/github/pull-request-confirmation-copy'
import { presentGitHubPRMergeState } from '@/components/github/github-pr-merge-state'
import { useGitHubPRMergeabilityRecheck } from '@/components/github/use-github-pr-mergeability-recheck'
import { resolveGitHubPRMergeMethods } from '../../../../../../shared/github/pull-requests/merge/pull-request-merge-methods'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { LoaderCircle, GitMerge, ChevronDown, ExternalLink } from 'lucide-react'
import type { TaskPageGitHubWorkItemMutationRunner } from '../mutations/task-page-github-work-item-mutation-types'
import { resolveTaskPullRequestRepo } from './task-page-github-review-model'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
export function PRMergeCell({
  item,
  repo,
  sourceContext,
  workItemMutation
}: {
  item: GitHubWorkItem
  repo: Repo | null
  sourceContext?: TaskSourceContext | null
  workItemMutation: TaskPageGitHubWorkItemMutationRunner
}): React.JSX.Element {
  const t = useTranslate()
  const [merging, setMerging] = useState(false)
  const confirm = useConfirmationDialog()
  const ownerTarget = useAppStore(
    useShallow((s) => getGitHubRepoRoutingTarget(s, repo?.id ?? null, sourceContext))
  )
  const triggerRef = useRef<HTMLButtonElement>(null)
  const isPR = item.type === 'pr'
  const mergeabilityTarget = useMemo(
    () =>
      isPR
        ? { url: item.url, repoPath: repo?.path ?? null, repoId: item.repoId, sourceContext }
        : null,
    [isPR, item.url, item.repoId, repo?.path, sourceContext]
  )
  const rechecked = useGitHubPRMergeabilityRecheck(
    isPR ? item : null,
    mergeabilityTarget,
    triggerRef
  )
  if (!isPR) {
    return (
      <span className="text-[11px] text-muted-foreground">
        {t('auto.components.TaskPage.b1eaa18ace', 'Issue')}
      </span>
    )
  }
  const mergePresentation = presentGitHubPRMergeState({ ...item, ...rechecked }, t)
  const mergeMethods = resolveGitHubPRMergeMethods(item.mergeMethodSettings)
  const prRepo = resolveTaskPullRequestRepo(item)
  const mergeMutationPending = workItemMutation.isIntentPending({
    item,
    intent: {
      type: 'merge'
    },
    sourceContext
  })
  const autoMergeMutationPending = mergePresentation.autoMergeAction
    ? workItemMutation.isIntentPending({
        item,
        intent: {
          type: 'setAutoMerge',
          enabled: mergePresentation.autoMergeAction.kind === 'enable'
        },
        sourceContext
      })
    : false
  const mergeDisabled =
    !repo || merging || mergeMutationPending || !mergePresentation.directMergeAvailable
  const handleMerge = async (method: GitHubPRMergeMethod): Promise<void> => {
    if (!repo || mergeDisabled) {
      return
    }
    const label = getPullRequestMergeMethodLabel(method)
    const confirmed = await confirm({
      title: getPullRequestMergeConfirmationTitle(method, item.number),
      description: t(
        'auto.components.TaskPage.0506a78337',
        'This will update the pull request on GitHub.'
      ),
      confirmLabel: label
    })
    if (!confirmed) {
      return
    }
    setMerging(true)
    try {
      await workItemMutation.run({
        item,
        intent: {
          type: 'merge'
        },
        sourceContext,
        successToast: t('auto.components.TaskPage.a161925adc', 'Pull request merged'),
        errorToast: t('auto.components.TaskPage.88f478cdef', 'Failed to merge pull request'),
        mutate: async () => {
          const target = ownerTarget
          const runtimeRepoId =
            sourceContext?.provider === 'github' ? (sourceContext.repoId ?? repo.id) : repo.id
          return target.kind === 'environment'
            ? callRuntimeRpc<{
                ok: boolean
                error?: string
              }>(
                target,
                'github.mergePR',
                {
                  repo: runtimeRepoId,
                  prNumber: item.number,
                  method,
                  prRepo,
                  expectedHeadSha: item.headSha ?? null
                },
                {
                  timeoutMs: 30_000
                }
              )
            : window.api.gh.mergePR({
                repoPath: repo.path,
                repoId: repo.id,
                sourceContext,
                prNumber: item.number,
                method,
                prRepo,
                expectedHeadSha: item.headSha ?? null
              })
        }
      })
    } finally {
      setMerging(false)
    }
  }
  const handleAutoMerge = async (): Promise<void> => {
    if (!repo || autoMergeMutationPending || !mergePresentation.autoMergeAction) {
      return
    }
    const enabled = mergePresentation.autoMergeAction.kind === 'enable'
    setMerging(true)
    try {
      await workItemMutation.run({
        item,
        intent: {
          type: 'setAutoMerge',
          enabled
        },
        sourceContext,
        successToast: enabled
          ? t('auto.components.TaskPage.fed317634c', 'Auto-merge enabled')
          : t('auto.components.TaskPage.a5bf86defe', 'Auto-merge disabled'),
        errorToast: enabled
          ? t('auto.components.TaskPage.a3318684bc', 'Failed to enable auto-merge')
          : t('auto.components.TaskPage.1a9ea003dc', 'Failed to disable auto-merge'),
        mutate: async () => {
          const target = ownerTarget
          const runtimeRepoId =
            sourceContext?.provider === 'github' ? (sourceContext.repoId ?? repo.id) : repo.id
          return target.kind === 'environment'
            ? callRuntimeRpc<{
                ok: boolean
                error?: string
              }>(
                target,
                'github.setPRAutoMerge',
                {
                  repo: runtimeRepoId,
                  prNumber: item.number,
                  enabled,
                  method: enabled ? mergeMethods.defaultMethod : undefined,
                  prRepo
                },
                {
                  timeoutMs: 30_000
                }
              )
            : window.api.gh.setPRAutoMerge({
                repoPath: repo.path,
                repoId: repo.id,
                sourceContext,
                prNumber: item.number,
                enabled,
                method: enabled ? mergeMethods.defaultMethod : undefined,
                prRepo
              })
        }
      })
    } finally {
      setMerging(false)
    }
  }
  return (
    <DropdownMenu modal={false}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <button
              ref={triggerRef}
              type="button"
              onClick={(event) => event.stopPropagation()}
              className={cn(
                'inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium transition hover:brightness-110',
                mergePresentation.tone
              )}
            >
              {merging ? (
                <LoaderCircle className="size-3 animate-spin text-muted-foreground" />
              ) : (
                <GitMerge className="size-3" />
              )}
              <span className="truncate">{mergePresentation.label}</span>
              <ChevronDown className="size-2.5 opacity-60" />
            </button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6}>
          {mergePresentation.tooltip}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="start" onClick={(event) => event.stopPropagation()}>
        {mergePresentation.autoMergeAction && (
          <DropdownMenuItem
            disabled={!repo || merging || autoMergeMutationPending}
            onSelect={() => void handleAutoMerge()}
          >
            <GitMerge className="size-4" />
            {mergePresentation.autoMergeAction.label}
          </DropdownMenuItem>
        )}
        {mergePresentation.autoMergeAction && <DropdownMenuSeparator />}
        {mergeMethods.methods.map((method) => (
          <DropdownMenuItem
            key={method}
            disabled={mergeDisabled}
            onSelect={() => void handleMerge(method)}
          >
            <GitMerge className="size-4" />
            {getPullRequestMergeMethodLabel(method, t)}
          </DropdownMenuItem>
        ))}
        <DropdownMenuItem onSelect={() => openAppHttpLink(item.url)}>
          <ExternalLink className="size-4" />
          {t('auto.components.TaskPage.37d60046e3', 'Open GitHub merge box')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
