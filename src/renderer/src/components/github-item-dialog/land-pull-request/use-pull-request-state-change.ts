import { useState } from 'react'
import { toast } from 'sonner'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import type { TaskSourceContext } from '#shared/work-items/task-source-context'
import { runPullRequestStateUpdate } from '@/components/github/github-work-item-edit-mutations'
import { resolvePullRequestRepo } from '@/components/github/github-work-item-identity'
import { getPullRequestStateConfirmationTitle } from '@/components/github/pull-request-confirmation-copy'
import { useTranslate } from '@/i18n/use-translate'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { useAppStore } from '@/store/index'
import type { GitHubItemDialogProjectOrigin } from '../load-item-details/github-item-dialog-types'

/** Closes an open pull request or reopens a closed one, shown at once and taken back if GitHub refuses. */
export function usePullRequestStateChange({
  item,
  localState,
  canMutateState,
  repoPath,
  repoId,
  sourceContext,
  projectOrigin,
  holdState,
  showState,
  announce,
  onMutated
}: {
  item: GitHubWorkItem
  localState: GitHubWorkItem['state']
  canMutateState: boolean
  repoPath: string | null
  repoId: string | null
  sourceContext?: TaskSourceContext | null
  projectOrigin: GitHubItemDialogProjectOrigin | undefined
  holdState: (state: GitHubWorkItem['state']) => { revert: () => boolean }
  showState: (state: GitHubWorkItem['state']) => void
  announce: (message: string) => void
  onMutated: () => void
}): { nextState: 'open' | 'closed'; statePending: boolean; changeState: () => Promise<void> } {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const [statePending, setStatePending] = useState(false)
  const nextState = localState === 'closed' ? 'open' : 'closed'

  const changeState = async (): Promise<void> => {
    if (!canMutateState || statePending) {
      return
    }
    const confirmed = await confirm({
      title: getPullRequestStateConfirmationTitle(nextState, item.number),
      description:
        nextState === 'closed'
          ? t(
              'auto.components.GitHubItemDialog.de45fedf7b',
              'This will close the pull request on GitHub.'
            )
          : t(
              'auto.components.GitHubItemDialog.b6f1b7adbd',
              'This will reopen the pull request on GitHub.'
            ),
      confirmLabel:
        nextState === 'closed'
          ? t('auto.components.GitHubItemDialog.4aecf121e7', 'Close')
          : t('auto.components.GitHubItemDialog.8812225174', 'Reopen'),
      confirmVariant: nextState === 'closed' ? 'destructive' : 'default'
    })
    if (!confirmed) {
      return
    }
    setStatePending(true)
    const held = holdState(nextState)
    showState(nextState)
    try {
      await runPullRequestStateUpdate({
        repoPath,
        repoId,
        sourceContext,
        projectOrigin,
        number: item.number,
        prRepo: resolvePullRequestRepo(item, projectOrigin),
        updates: { state: nextState }
      })
      useAppStore.getState().recordFeatureInteraction('github-tasks')
      announce(
        nextState === 'closed'
          ? t('auto.components.GitHubItemDialog.9f88657c4e', 'Pull request closed')
          : t('auto.components.GitHubItemDialog.bd3b4492a0', 'Pull request reopened')
      )
    } catch (err) {
      if (held.revert()) {
        showState(localState)
      }
      // Why: full sentences per branch — interpolating a lowercased label breaks locales with different casing rules.
      toast.error(
        readIpcErrorDetail(err) ??
          (nextState === 'closed'
            ? t('auto.components.GitHubItemDialog.09d67a0f9b', 'Failed to close pull request')
            : t('auto.components.GitHubItemDialog.88809e79db', 'Failed to reopen pull request'))
      )
    } finally {
      setStatePending(false)
      // Why: a failed response doesn't prove the host kept the old state; reread after the revert so the dialog shows what landed.
      onMutated()
    }
  }

  return { nextState, statePending, changeState }
}
