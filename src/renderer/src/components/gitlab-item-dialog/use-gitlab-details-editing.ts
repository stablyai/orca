import { gitLabApiFor } from '@/runtime/repository-gitlab/gitlab-owner-api'
import { useCallback, useRef } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type { GitLabMRUpdate, GitLabWorkItem } from '../../../../shared/gitlab/gitlab-types'
import {
  formatGitLabLabelDraft,
  normalizeGitLabLabels,
  parseGitLabLabelDraft,
  showGitLabMutationError
} from './gitlab-item-dialog-parts'
import type { GitLabDialogRepoSelector } from './gitlab-item-dialog-types'
import type { GitLabItemDialogState } from './use-gitlab-item-dialog-state'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'

function withoutLabels(labels: readonly string[], excluded: readonly string[]): string[] {
  const excludedKeys = new Set(excluded.map((label) => label.toLowerCase()))
  return labels.filter((label) => !excludedKeys.has(label.trim().toLowerCase()))
}

export function useGitLabDetailsEditing(
  item: GitLabWorkItem | null,
  repoSelector: GitLabDialogRepoSelector | null,
  state: GitLabItemDialogState,
  handleRefresh: () => void,
  onItemChanged: () => void
) {
  const {
    bodyDraft,
    claimDetailsOwner,
    details,
    editingDetails,
    labelDraft,
    labelOptions,
    labelOptionsLoading,
    mountedRef,
    setBodyDraft,
    setDetails,
    setDetailsSaving,
    setEditingDetails,
    setLabelDraft,
    setLabelOptions,
    setLabelOptionsLoading,
    setTitleDraft,
    titleDraft
  } = state
  // Why: the form keeps its drafts across rereads, so only the values it opened with show what the user changed.
  const editStartRef = useRef<{
    title: string
    body: string
    labels: string[]
    unconfirmedUpdates: GitLabMRUpdate
  } | null>(null)
  const loadGitLabLabelOptions = useCallback(async (): Promise<void> => {
    if (!repoSelector || labelOptions !== null || labelOptionsLoading) {
      return
    }
    setLabelOptionsLoading(true)
    const ownsResult = claimDetailsOwner()
    try {
      // Opened by the user's Edit click, so it may start the repo's stopped WSL distro.
      const labels = await gitLabApiFor(repoSelector).listLabels({
        ...repoSelector,
        wakeWslDistro: true
      })
      if (ownsResult()) {
        setLabelOptions(normalizeGitLabLabels(labels))
      }
    } catch {
      // Options stay unset so the next click asks again.
    } finally {
      if (mountedRef.current) {
        setLabelOptionsLoading(false)
      }
    }
  }, [
    claimDetailsOwner,
    labelOptions,
    labelOptionsLoading,
    mountedRef,
    repoSelector,
    setLabelOptions,
    setLabelOptionsLoading
  ])

  const handleStartDetailsEdit = useCallback((): void => {
    if (!item || !details || item.type !== 'mr') {
      return
    }
    const title = details.item.title || item.title
    const labels = normalizeGitLabLabels(details.item.labels ?? item.labels)
    editStartRef.current = { title, body: details.body, labels, unconfirmedUpdates: {} }
    setTitleDraft(title)
    setBodyDraft(details.body)
    setLabelDraft(formatGitLabLabelDraft(labels))
    setEditingDetails(true)
    void loadGitLabLabelOptions()
  }, [
    details,
    item,
    loadGitLabLabelOptions,
    setBodyDraft,
    setEditingDetails,
    setLabelDraft,
    setTitleDraft
  ])

  const handleCancelDetailsEdit = useCallback((): void => {
    setEditingDetails(false)
    setTitleDraft('')
    setBodyDraft('')
    setLabelDraft('')
  }, [setBodyDraft, setEditingDetails, setLabelDraft, setTitleDraft])

  const handleSaveDetails = useCallback(async (): Promise<void> => {
    const editStart = editStartRef.current
    if (!item || !details || !editStart || !repoSelector || item.type !== 'mr') {
      return
    }
    const nextTitle = titleDraft.trim()
    const nextBody = bodyDraft
    const nextLabels = parseGitLabLabelDraft(labelDraft)
    if (!nextTitle) {
      toast.error(translate('auto.components.GitLabItemDialog.98718490e4', 'MR title is required.'))
      return
    }

    // Why: a failed save may still have landed, so what it changed is sent again, even when undone since.
    const { unconfirmedUpdates } = editStart
    const retriedLabels = [
      ...(unconfirmedUpdates.addLabels ?? []),
      ...(unconfirmedUpdates.removeLabels ?? [])
    ]
    const addLabels = withoutLabels(nextLabels, withoutLabels(editStart.labels, retriedLabels))
    const removeLabels = withoutLabels(
      normalizeGitLabLabels([...editStart.labels, ...retriedLabels]),
      nextLabels
    )
    const updates: GitLabMRUpdate = {}
    if (nextTitle !== editStart.title || unconfirmedUpdates.title !== undefined) {
      updates.title = nextTitle
    }
    const { body: failedBody, unconfirmedBodies = [] } = unconfirmedUpdates
    if (nextBody !== editStart.body || failedBody !== undefined) {
      updates.body = nextBody
      updates.baseBody = editStart.body
      if (failedBody !== undefined) {
        updates.unconfirmedBodies = [...new Set([...unconfirmedBodies, failedBody])]
      }
    }
    if (addLabels.length > 0) {
      updates.addLabels = addLabels
    }
    if (removeLabels.length > 0) {
      updates.removeLabels = removeLabels
    }
    if (Object.keys(updates).length === 0) {
      handleCancelDetailsEdit()
      return
    }

    setDetailsSaving(true)
    editStart.unconfirmedUpdates = updates
    const ownsResult = claimDetailsOwner()
    try {
      const res = await gitLabApiFor(repoSelector).updateMR({
        ...repoSelector,
        iid: item.number,
        projectRef: item.projectRef,
        updates
      })
      if (res.ok) {
        if (ownsResult()) {
          setDetails((current) =>
            current
              ? {
                  ...current,
                  body: updates.body ?? current.body,
                  item: {
                    ...current.item,
                    title: updates.title ?? current.item.title,
                    labels: normalizeGitLabLabels([
                      ...withoutLabels(current.item.labels ?? item.labels, removeLabels),
                      ...addLabels
                    ])
                  }
                }
              : current
          )
          setLabelOptions((current) =>
            current ? normalizeGitLabLabels([...current, ...nextLabels]) : current
          )
          setEditingDetails(false)
          setTitleDraft('')
          setBodyDraft('')
          setLabelDraft('')
          useAppStore.getState().recordFeatureInteraction('gitlab-tasks')
        }
      } else {
        if (res.bodyNotSent) {
          editStart.unconfirmedUpdates = { ...updates, body: failedBody, unconfirmedBodies }
        }
        if (mountedRef.current) {
          toast.error(codeHostErrorText(res))
        }
      }
    } catch (error) {
      if (mountedRef.current) {
        showGitLabMutationError(error)
      }
    } finally {
      onItemChanged()
      // Only while this item is still shown: a switched-to item keeps its own read and busy state.
      if (ownsResult()) {
        setDetailsSaving(false)
        // Why: a failed response doesn't prove the host kept the old details; reread (drafts stay) on every attempted write.
        handleRefresh()
      }
    }
  }, [
    bodyDraft,
    claimDetailsOwner,
    details,
    handleCancelDetailsEdit,
    handleRefresh,
    item,
    labelDraft,
    mountedRef,
    onItemChanged,
    repoSelector,
    setBodyDraft,
    setDetails,
    setDetailsSaving,
    setEditingDetails,
    setLabelDraft,
    setLabelOptions,
    setTitleDraft,
    titleDraft
  ])

  const hasUnsavedChanges = (): boolean => {
    const editStart = editStartRef.current
    return (
      editingDetails &&
      editStart !== null &&
      (titleDraft.trim() !== editStart.title ||
        bodyDraft !== editStart.body ||
        formatGitLabLabelDraft(parseGitLabLabelDraft(labelDraft)) !==
          formatGitLabLabelDraft(editStart.labels))
    )
  }

  return {
    handleCancelDetailsEdit,
    handleSaveDetails,
    handleStartDetailsEdit,
    hasUnsavedChanges,
    loadGitLabLabelOptions
  }
}

export type GitLabDetailsEditing = ReturnType<typeof useGitLabDetailsEditing>
