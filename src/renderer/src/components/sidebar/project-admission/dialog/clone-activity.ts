import { create } from 'zustand'
import type { Translate } from '@/i18n/use-translate'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import type { GitCloneProgress } from '../../../../../../shared/git/clone/clone-progress'
import { createNonSecureContextUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'

type CloneDetails = {
  folderName?: string
  destination: string
  hostLabel?: string | null
}

export type CloneTask = CloneDetails & {
  stage: 'cloning' | 'canceling' | 'adding' | 'opening' | 'failed'
  progress?: GitCloneProgress
  cancel?: () => void
  error?: string
}

export type CloneActivity = { stage: 'checking' } | CloneTask

export function cloneActivityLabel(activity: CloneActivity, t: Translate): string {
  switch (activity.stage) {
    case 'checking':
      return t('auto.components.sidebar.useAddRepoCloneFlow.checking', 'Checking folder…')
    case 'canceling':
      return t('auto.components.sidebar.useAddRepoCloneFlow.canceling', 'Canceling…')
    case 'adding':
      return t('auto.components.sidebar.useAddRepoCloneFlow.adding', 'Adding project…')
    case 'opening':
      return t('auto.components.sidebar.addRepoBusyLabels.openingProject', 'Opening project...')
    case 'failed':
      return t('auto.components.sidebar.useAddRepoCloneFlow.failed', 'Couldn’t clone repository')
    case 'cloning':
      return (
        activity.progress?.phase ??
        t('auto.components.sidebar.AddRepoSteps.69f5b5380d', 'Cloning...')
      )
  }
}

// Kept outside the project catalog so unfinished clones never become persisted or selectable repos.
export const useMinimizedClones = create<Record<string, CloneTask>>(() => ({}))

export function removeMinimizedClone(id: string): void {
  const tasks = { ...useMinimizedClones.getState() }
  delete tasks[id]
  useMinimizedClones.setState(tasks, true)
}

export function createCloneActivity(
  details: CloneDetails,
  local: boolean,
  onActivity: (activity: CloneTask) => void
) {
  const id = createNonSecureContextUuid()
  let minimized = false
  let settled = false
  let activity: CloneTask = { ...details, stage: 'cloning', cancel: local ? cancel : undefined }

  function publish(next: CloneTask): void {
    activity = next
    if (!minimized) {
      onActivity(activity)
    } else {
      useMinimizedClones.setState({ [id]: activity })
    }
  }

  function cancel(): void {
    if (settled || !activity.cancel) {
      return
    }
    const previous = activity
    publish({ ...details, stage: 'canceling' })
    void window.api.repos.cloneAbort(id).catch((error) => {
      if (!settled && activity.stage === 'canceling') {
        publish({ ...previous, error: extractIpcErrorMessage(error, String(error)) })
      }
    })
  }

  const unsubscribe = local
    ? window.api.repos.onCloneProgress(id, (progress) => {
        if (settled) {
          return
        }
        // A successful Git exit wins even if Cancel crossed the final progress event.
        if ('stage' in progress) {
          publish({ ...details, stage: progress.stage })
          return
        }
        if (activity.stage !== 'cloning') {
          return
        }
        if (
          activity.progress?.phase !== progress.phase ||
          activity.progress.percent !== progress.percent
        ) {
          publish({ ...activity, progress })
        }
      })
    : undefined
  publish(activity)

  return {
    id,
    minimize() {
      if (settled || minimized) {
        return
      }
      minimized = true
      publish(activity)
    },
    fail(message: string) {
      if (activity.stage === 'canceling' && message === 'Clone aborted') {
        return true
      }
      if (!minimized) {
        return false
      }
      publish({ ...details, stage: 'failed', error: message })
      return true
    },
    dispose() {
      settled = true
      unsubscribe?.()
      if (minimized && activity.stage !== 'failed') {
        removeMinimizedClone(id)
      }
    }
  }
}
