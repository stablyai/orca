import { toast } from 'sonner'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { notifyWorkItemDetailsMutation } from '@/components/github/github-work-item-comment-mutations'
import { runPullRequestStateUpdate } from '@/components/github/github-work-item-edit-mutations'
import { getGitHubRuntimeRepoId } from '@/lib/work-items/github/github-source-runtime-context'
import {
  getPullRequestMergeConfirmationTitle,
  getPullRequestMergeMethodLabel,
  getPullRequestStateConfirmationTitle
} from '@/components/github/pull-request-confirmation-copy'
import type { resolveGitHubPRMergeMethods } from '../../../../../shared/github/pull-requests/merge/pull-request-merge-methods'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../../../shared/github/repositories/repository-identity'
import type { GitHubPRMergeMethod } from '../../../../../shared/github/pull-requests/pull-request-types'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'
import type { PullRequestPageProjectOrigin } from '../page-types'
import { translate } from '@/i18n/i18n'
import type { GitHubPRMergeStatePresentation } from '@/components/github/github-pr-merge-state'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'
import { assertTaskPageGitHubDialogStateAuthority } from '@/components/task-page/github/mutations/task-page-github-dialog-state-authority'
import { parseGitHubIssueOrPRLink } from '../../../../../shared/github/repositories/links'
import { appStoreActions } from '@/store/actions'

/** Keeps a search-lagged Tasks refetch from undoing a confirmed write. */
function holdPullRequestState(
  { item, sourceContext }: { item: GitHubWorkItem; sourceContext?: TaskSourceContext | null },
  state: GitHubWorkItem['state']
): void {
  assertTaskPageGitHubDialogStateAuthority({
    repoId: item.repoId,
    itemId: item.id,
    state,
    sourceContext,
    ownerRepo: parseGitHubIssueOrPRLink(item.url)?.slug
  })
}

export async function changePullRequestState(args: {
  canMutateState: boolean
  statePending: boolean
  nextState: 'open' | 'closed'
  localState: GitHubWorkItem['state']
  item: GitHubWorkItem
  repoPath: string | null
  repoId: string | null
  sourceContext?: TaskSourceContext | null
  projectOrigin: PullRequestPageProjectOrigin | undefined
  prRepo: GitHubOwnerRepo | null
  confirm: (options: {
    title: string
    description: string
    confirmLabel: string
    confirmVariant?: 'destructive' | 'default'
  }) => Promise<boolean>
  setStatePending: (value: boolean) => void
  applyStatePatch: (state: GitHubWorkItem['state']) => void
  announce: (message: string) => void
  onMutated: () => void
}): Promise<void> {
  if (!args.canMutateState || args.statePending) {
    return
  }
  const label =
    args.nextState === 'closed'
      ? translate('auto.components.PullRequestPage.77482513f8', 'Close')
      : translate('auto.components.PullRequestPage.2f5195c6a0', 'Reopen')
  const confirmed = await args.confirm({
    title: getPullRequestStateConfirmationTitle(args.nextState, args.item.number),
    description:
      args.nextState === 'closed'
        ? translate(
            'auto.components.PullRequestPage.5a65651096',
            'This will close the pull request on GitHub.'
          )
        : translate(
            'auto.components.PullRequestPage.3d77438c92',
            'This will reopen the pull request on GitHub.'
          ),
    confirmLabel: label,
    confirmVariant: args.nextState === 'closed' ? 'destructive' : 'default'
  })
  if (!confirmed) {
    return
  }
  const previousState = args.localState
  args.setStatePending(true)
  args.applyStatePatch(args.nextState)
  try {
    await runPullRequestStateUpdate({
      repoPath: args.repoPath,
      repoId: args.repoId,
      sourceContext: args.sourceContext,
      projectOrigin: args.projectOrigin,
      number: args.item.number,
      prRepo: args.prRepo,
      updates: { state: args.nextState }
    })
    holdPullRequestState(args, args.nextState)
    // A search that landed during the write may have restored the old state.
    args.applyStatePatch(args.nextState)
    appStoreActions.recordFeatureInteraction('github-tasks')
    args.announce(
      args.nextState === 'closed'
        ? translate('auto.components.PullRequestPage.7aa3b5f706', 'Pull request closed')
        : translate('auto.components.PullRequestPage.710e47aa06', 'Pull request reopened')
    )
  } catch (err) {
    args.applyStatePatch(previousState)
    // Why: full sentences per state — interpolating the localized verb into a template mangles other locales.
    toast.error(
      readIpcErrorDetail(err) ??
        (args.nextState === 'closed'
          ? translate(
              'auto.components.PullRequestPage.closePullRequestFailed',
              'Failed to close pull request'
            )
          : translate(
              'auto.components.PullRequestPage.reopenPullRequestFailed',
              'Failed to reopen pull request'
            ))
    )
  } finally {
    args.setStatePending(false)
    // Why: a failed response doesn't prove the host kept the old state; reread after the revert so the page shows what landed.
    args.onMutated()
  }
}

export async function mergePullRequest(args: {
  mergeDisabled: boolean
  method: GitHubPRMergeMethod
  item: GitHubWorkItem
  /** The PR head the page shows; the host refuses the merge if GitHub's head moved past it. */
  expectedHeadSha: string | null
  repoPath: string | null
  repoId: string | null
  sourceContext?: TaskSourceContext | null
  prRepo: GitHubOwnerRepo | null
  mergeTarget: RuntimeClientTarget
  confirm: (options: {
    title: string
    description: string
    confirmLabel: string
  }) => Promise<boolean>
  setMergePending: (value: boolean) => void
  applyStatePatch: (state: GitHubWorkItem['state']) => void
  announce: (message: string) => void
  onMutated: () => void
}): Promise<void> {
  if (args.mergeDisabled) {
    return
  }
  const label = getPullRequestMergeMethodLabel(args.method)
  const confirmed = await args.confirm({
    title: getPullRequestMergeConfirmationTitle(args.method, args.item.number),
    description: translate(
      'auto.components.PullRequestPage.a63b3c159c',
      'This will update the pull request on GitHub.'
    ),
    confirmLabel: label
  })
  if (!confirmed) {
    return
  }
  args.setMergePending(true)
  try {
    const result =
      args.mergeTarget.kind === 'environment'
        ? await callRuntimeRpc(
            args.mergeTarget,
            'github.mergePR',
            {
              repo: getGitHubRuntimeRepoId(args.sourceContext, args.repoId ?? args.item.repoId),
              prNumber: args.item.number,
              method: args.method,
              prRepo: args.prRepo,
              expectedHeadSha: args.expectedHeadSha
            },
            { timeoutMs: 30_000 }
          )
        : await window.api.gh.mergePR({
            repoPath: args.repoPath ?? '',
            repoId: args.repoId ?? undefined,
            sourceContext: args.sourceContext,
            prNumber: args.item.number,
            method: args.method,
            prRepo: args.prRepo,
            expectedHeadSha: args.expectedHeadSha
          })
    if (!result.ok) {
      toast.error(codeHostErrorText(result))
      return
    }
    // A queued merge leaves the PR open.
    if (!result.queued) {
      holdPullRequestState(args, 'merged')
      args.applyStatePatch('merged')
    }
    if (args.mergeTarget.kind === 'environment') {
      notifyWorkItemDetailsMutation(
        {
          repoPath: args.repoPath ?? '',
          repoId: args.item.repoId,
          sourceContext: args.sourceContext,
          type: 'pr',
          number: args.item.number
        },
        { local: false }
      )
    }
    appStoreActions.recordFeatureInteraction('github-tasks')
    args.announce(translate('auto.components.PullRequestPage.c57873d721', 'Pull request merged'))
  } catch (err) {
    toast.error(
      readIpcErrorDetail(err) ??
        translate('auto.components.PullRequestPage.aae645d36d', 'Failed to merge pull request')
    )
  } finally {
    args.setMergePending(false)
    // Why: a failed response doesn't prove the host kept the old state; reread on every attempted write.
    args.onMutated()
  }
}

export async function setPullRequestAutoMerge(args: {
  canMergeWithRepoContext: boolean
  mergePresentation: GitHubPRMergeStatePresentation
  item: GitHubWorkItem
  repoPath: string | null
  repoId: string | null
  sourceContext?: TaskSourceContext | null
  prRepo: GitHubOwnerRepo | null
  mergeTarget: RuntimeClientTarget
  mergeMethods: ReturnType<typeof resolveGitHubPRMergeMethods>
  setMergePending: (value: boolean) => void
  onMutated: () => void
}): Promise<void> {
  if (!args.canMergeWithRepoContext || !args.mergePresentation.autoMergeAction) {
    return
  }
  const enabled = args.mergePresentation.autoMergeAction.kind === 'enable'
  args.setMergePending(true)
  try {
    const result =
      args.mergeTarget.kind === 'environment'
        ? await callRuntimeRpc(
            args.mergeTarget,
            'github.setPRAutoMerge',
            {
              repo: getGitHubRuntimeRepoId(args.sourceContext, args.repoId ?? args.item.repoId),
              prNumber: args.item.number,
              enabled,
              method: enabled ? args.mergeMethods.defaultMethod : undefined,
              prRepo: args.prRepo
            },
            { timeoutMs: 30_000 }
          )
        : await window.api.gh.setPRAutoMerge({
            repoPath: args.repoPath ?? '',
            repoId: args.repoId ?? undefined,
            sourceContext: args.sourceContext,
            prNumber: args.item.number,
            enabled,
            method: enabled ? args.mergeMethods.defaultMethod : undefined,
            prRepo: args.prRepo
          })
    if (!result.ok) {
      toast.error(codeHostErrorText(result))
      return
    }
    if (args.mergeTarget.kind === 'environment') {
      notifyWorkItemDetailsMutation(
        {
          repoPath: args.repoPath ?? '',
          repoId: args.item.repoId,
          sourceContext: args.sourceContext,
          type: 'pr',
          number: args.item.number
        },
        { local: false }
      )
    }
    appStoreActions.recordFeatureInteraction('github-tasks')
    toast.success(
      enabled
        ? translate('auto.components.PullRequestPage.5edbe7eefa', 'Auto-merge enabled')
        : translate('auto.components.PullRequestPage.0f5821b035', 'Auto-merge disabled')
    )
  } catch (err) {
    toast.error(
      readIpcErrorDetail(err) ??
        (enabled
          ? translate('auto.components.PullRequestPage.d31f4b508c', 'Failed to enable auto-merge')
          : translate('auto.components.PullRequestPage.973ef2fac9', 'Failed to disable auto-merge'))
    )
  } finally {
    args.setMergePending(false)
    args.onMutated()
  }
}
