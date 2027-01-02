import { toast } from 'sonner'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { errorMessage } from '#shared/errors/error-message'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'

export type AiReviewSettingsValue = NonNullable<GlobalSettings['aiReview']>

// Module scope, so every writer (Settings, remembered reviewers, a remounted section) shares one queue.
let saveQueue: Promise<unknown> = Promise.resolve()
// A save another settings write overtakes is persisted but never published to the store, so the
// next save starts from what the host acknowledged, unless the store has moved on since.
let acknowledged: {
  value: AiReviewSettingsValue
  stored: AiReviewSettingsValue | undefined
} | null = null

function latestAiReviewSettings(): AiReviewSettingsValue {
  const stored = useAppStore.getState().settings?.aiReview
  return acknowledged && stored === acknowledged.stored ? acknowledged.value : (stored ?? {})
}

/** Saves run one at a time, each built from the settings the previous one left, so quick edits
 *  never undo each other. A failed save is reported and resolves false. */
export function writeAiReviewSettings(
  change: (latest: AiReviewSettingsValue) => Partial<AiReviewSettingsValue>
): Promise<boolean> {
  const run = saveQueue
    .then(() => {
      const latest = latestAiReviewSettings()
      const storedAtStart = useAppStore.getState().settings?.aiReview
      return appStoreActions.updateSettingsOrThrow(
        { aiReview: { ...latest, ...change(latest) } },
        (saved) => {
          // Another client's change that reached the store meanwhile is newer than this reply.
          const stored = useAppStore.getState().settings?.aiReview
          acknowledged = stored === storedAtStart ? { value: saved.aiReview ?? {}, stored } : null
        }
      )
    })
    .then(
      () => true,
      (error: unknown) => {
        toast.error(errorMessage(error))
        return false
      }
    )
  saveQueue = run
  return run
}
