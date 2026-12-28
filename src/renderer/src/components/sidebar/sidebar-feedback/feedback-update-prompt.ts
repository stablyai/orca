import { useEffect } from 'react'
import { useAppStore } from '@/store/index'
import { stripClientEnvironmentFooter } from '../../../../../shared/feedback/client-environment-info'
import type { UpdateStatus } from '../../../../../shared/updater/update-status-types'

type KnownNewerUpdate = Extract<UpdateStatus, { state: 'available' | 'downloading' | 'downloaded' }>

/** A newer release the updater already found on the user's channel that Orca can install itself. */
export function getKnownNewerUpdate(status: UpdateStatus): KnownNewerUpdate | null {
  // Local and dedicated-repo builds are not ordinary releases.
  if (status.source !== undefined) {
    return null
  }
  if (status.state === 'available') {
    return status.externallyManaged ? null : status
  }
  return status.state === 'downloading' || status.state === 'downloaded' ? status : null
}

const RESTART_DRAFT_STORAGE_KEY = 'orca.feedbackDraftAcrossUpdate'

// Why: the draft store is memory-only, so text typed before "Restart to Update" would be lost.
export function saveFeedbackTextForRestart(text: string): void {
  try {
    localStorage.setItem(RESTART_DRAFT_STORAGE_KEY, text)
  } catch (error) {
    console.error('Failed to keep feedback text across the update restart:', error)
  }
}

export function hasFeedbackTextSavedForRestart(): boolean {
  try {
    return localStorage.getItem(RESTART_DRAFT_STORAGE_KEY) !== null
  } catch {
    return false
  }
}

export function takeFeedbackTextSavedForRestart(): string | null {
  try {
    const saved = localStorage.getItem(RESTART_DRAFT_STORAGE_KEY)
    if (saved !== null) {
      localStorage.removeItem(RESTART_DRAFT_STORAGE_KEY)
    }
    return saved
  } catch {
    return null
  }
}

/** Refills an empty draft with text saved before an update restart. */
export function useRestoreFeedbackTextAfterUpdate(open: boolean): void {
  useEffect(() => {
    if (!open) {
      return
    }
    const saved = takeFeedbackTextSavedForRestart()
    const { feedbackDraft, setFeedbackDraft } = useAppStore.getState()
    if (saved && stripClientEnvironmentFooter(feedbackDraft.feedback).trim() === '') {
      setFeedbackDraft({ feedback: saved })
    }
  }, [open])
}
