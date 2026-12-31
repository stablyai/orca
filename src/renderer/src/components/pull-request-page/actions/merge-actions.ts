import { toast } from 'sonner'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { runPullRequestStateUpdate } from '@/components/github/github-work-item-edit-mutations'
import {
  notifyRemotePullRequestChange,
  requestPullRequestAutoMerge,
  requestPullRequestMerge
} from '@/components/github/pull-request-merge-requests'
import {
  getPullRequestMergeConfirmationTitle,
  getPullRequestMergeMethodLabel,
  getPullRequestQueuedMessage,
  getPullRequestStateConfirmationTitle
} from '@/components/github/pull-request-confirmation-copy'
import type { resolveGitHubPRMergeMethods } from '#shared/github/pull-requests/merge/pull-request-merge-methods'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '#shared/github/repositories/repository-identity'
import type { GitHubPRMergeMethod } from '#shared/github/pull-requests/pull-request-types'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import type { TaskSourceContext } from '#shared/work-items/task-source-context'
import type { PullRequestPageProjectOrigin } from '../page-types'
import { translate } from '@/i18n/i18n'
import type { GitHubPRMergeStatePresentation } from '@/components/github/github-pr-merge-state'
import { failedRereadMessage } from '@/components/github-item-dialog/load-item-details/failed-details-reread'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'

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
  applyStatePatch: (state: GitHubWorkItem['state'], refused?: boolean) => void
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
    args.announce(
      args.nextState === 'closed'
        ? translate('auto.components.PullRequestPage.7aa3b5f706', 'Pull request closed')
        : translate('auto.components.PullRequestPage.710e47aa06', 'Pull request reopened')
    )
  } catch (err) {
    args.applyStatePatch(previousState, true)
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
  rereadFailed: () => boolean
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
  if (args.mergeDisabled || args.rereadFailed()) {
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
  if (args.rereadFailed()) {
    toast.error(failedRereadMessage())
    return
  }
  const address = { ...args, target: args.mergeTarget }
  args.setMergePending(true)
  try {
    const result = await requestPullRequestMerge(address, {
      method: args.method,
      expectedHeadSha: args.expectedHeadSha
    })
    if (!result.ok) {
      toast.error(codeHostErrorText(result))
      return
    }
    if (!result.queued) {
      args.applyStatePatch('merged')
    }
    notifyRemotePullRequestChange(address)
    if (result.queued) {
      toast.success(getPullRequestQueuedMessage())
    } else {
      args.announce(translate('auto.components.PullRequestPage.c57873d721', 'Pull request merged'))
    }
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
  rereadFailed: () => boolean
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
  if (enabled && args.rereadFailed()) {
    return
  }
  const address = { ...args, target: args.mergeTarget }
  args.setMergePending(true)
  try {
    const result = await requestPullRequestAutoMerge(address, {
      enabled,
      method: enabled ? args.mergeMethods.defaultMethod : undefined
    })
    if (!result.ok) {
      toast.error(codeHostErrorText(result))
      return
    }
    notifyRemotePullRequestChange(address)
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
