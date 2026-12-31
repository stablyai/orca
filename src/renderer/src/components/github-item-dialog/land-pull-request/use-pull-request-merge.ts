import { useState } from 'react'
import { toast } from 'sonner'
import type { GitHubPRMergeMethod } from '#shared/github/pull-requests/pull-request-types'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import {
  getPullRequestMergeConfirmationTitle,
  getPullRequestMergeMethodLabel,
  getPullRequestQueuedMessage
} from '@/components/github/pull-request-confirmation-copy'
import {
  notifyRemotePullRequestChange,
  requestPullRequestAutoMerge,
  requestPullRequestMerge,
  type PullRequestMergeAddress
} from '@/components/github/pull-request-merge-requests'
import { failedRereadMessage } from '../load-item-details/failed-details-reread'
import { useTranslate } from '@/i18n/use-translate'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { useAppStore } from '@/store/index'

/** Merges a pull request, or turns its auto-merge on or off. Callers decide when to offer each. */
export function usePullRequestMerge({
  address,
  expectedHeadSha,
  holdState,
  showState,
  announce,
  onMutated,
  rereadFailed
}: {
  address: PullRequestMergeAddress
  expectedHeadSha: string | null
  holdState: (state: GitHubWorkItem['state']) => void
  showState: (state: GitHubWorkItem['state']) => void
  announce: (message: string) => void
  onMutated: () => void
  rereadFailed: () => boolean
}): {
  mergePending: boolean
  merge: (method: GitHubPRMergeMethod) => Promise<void>
  setAutoMerge: (enabled: boolean, method: GitHubPRMergeMethod) => Promise<void>
} {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const [mergePending, setMergePending] = useState(false)

  const merge = async (method: GitHubPRMergeMethod): Promise<void> => {
    if (mergePending || rereadFailed()) {
      return
    }
    const confirmed = await confirm({
      title: getPullRequestMergeConfirmationTitle(method, address.item.number),
      description: t(
        'auto.components.GitHubItemDialog.a27ee5ca1a',
        'This will update the pull request on GitHub.'
      ),
      confirmLabel: getPullRequestMergeMethodLabel(method)
    })
    if (!confirmed) {
      return
    }
    if (rereadFailed()) {
      toast.error(failedRereadMessage(t))
      return
    }
    setMergePending(true)
    try {
      const result = await requestPullRequestMerge(address, { method, expectedHeadSha })
      if (!result.ok) {
        toast.error(
          codeHostErrorText(result) ||
            t('auto.components.GitHubItemDialog.aba792c8b3', 'Failed to merge pull request')
        )
        return
      }
      if (!result.queued) {
        holdState('merged')
        showState('merged')
      }
      notifyRemotePullRequestChange(address)
      useAppStore.getState().recordFeatureInteraction('github-tasks')
      if (result.queued) {
        toast.success(getPullRequestQueuedMessage())
      } else {
        announce(t('auto.components.GitHubItemDialog.dbe5e2448e', 'Pull request merged'))
      }
    } catch (err) {
      toast.error(
        readIpcErrorDetail(err) ??
          t('auto.components.GitHubItemDialog.aba792c8b3', 'Failed to merge pull request')
      )
    } finally {
      setMergePending(false)
      // Why: a failed response doesn't prove the host kept the old state; reread on every attempted write.
      onMutated()
    }
  }

  const setAutoMerge = async (enabled: boolean, method: GitHubPRMergeMethod): Promise<void> => {
    if (mergePending || (enabled && rereadFailed())) {
      return
    }
    const failedMessage = (): string =>
      enabled
        ? t('auto.components.GitHubItemDialog.825a8fb8cd', 'Failed to enable auto-merge')
        : t('auto.components.GitHubItemDialog.ce360fc318', 'Failed to disable auto-merge')
    setMergePending(true)
    try {
      const result = await requestPullRequestAutoMerge(address, {
        enabled,
        method: enabled ? method : undefined
      })
      if (!result.ok) {
        toast.error(codeHostErrorText(result) || failedMessage())
        return
      }
      notifyRemotePullRequestChange(address)
      useAppStore.getState().recordFeatureInteraction('github-tasks')
      toast.success(
        enabled
          ? t('auto.components.GitHubItemDialog.a35ea5a0f6', 'Auto-merge enabled')
          : t('auto.components.GitHubItemDialog.4b390bd50d', 'Auto-merge disabled')
      )
    } catch (err) {
      toast.error(readIpcErrorDetail(err) ?? failedMessage())
    } finally {
      setMergePending(false)
      onMutated()
    }
  }

  return { mergePending, merge, setAutoMerge }
}
