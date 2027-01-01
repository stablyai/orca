import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type { GlobalSettings } from '#shared/settings/global-settings-types'

const SAVE_FAILED_TOAST_ID = 'native-chat-rewind-files-choice-save-failed'
let latestSave = 0
// The latest confirmed choice, until the store holds it. `savedOver` is the settings the store
// still held once the save finished: another settings write can skip this save's own publish.
let pending: { restoreFiles: boolean; savedOver?: GlobalSettings | null } | null = null

/** The choice a newly opened dialog starts from: a confirmation the store lacks wins over settings. */
export function nativeChatRewindRestoresFilesStart(saved: boolean): boolean {
  if (!pending) {
    return saved
  }
  // Settings published after the save carry it, or a newer choice from another window.
  const published =
    pending.savedOver !== undefined && pending.savedOver !== useAppStore.getState().settings
  return published ? saved : pending.restoreFiles
}

/**
 * Saves the file choice from a confirmed rewind.
 *
 * Why every confirmation writes: dialogs in other chats can be open with an older value, so
 * skipping a write that looks redundant could leave an earlier chat's choice saved last.
 */
export function rememberNativeChatRewindRestoresFiles(restoreFiles: boolean): void {
  const save = ++latestSave
  // The reply's value, not this one: another window can save between this write and its reply.
  let stored = restoreFiles
  pending = { restoreFiles }
  toast.dismiss(SAVE_FAILED_TOAST_ID)
  void useAppStore
    .getState()
    .updateSettingsOrThrow({ nativeChatRewindRestoresFiles: restoreFiles }, (reply) => {
      stored = reply.nativeChatRewindRestoresFiles ?? restoreFiles
    })
    .then(
      () => {
        if (save === latestSave) {
          const { settings } = useAppStore.getState()
          const held = settings?.nativeChatRewindRestoresFiles === stored
          pending = held ? null : { restoreFiles: stored, savedOver: settings }
        }
      },
      () => {
        // A newer confirmation owns the setting now; retrying this one would overwrite it.
        if (save !== latestSave) {
          return
        }
        // New dialogs fall back to the saved value, which is what the next rewind will remember.
        pending = null
        showSaveFailedToast(save, restoreFiles)
      }
    )
}

function showSaveFailedToast(save: number, restoreFiles: boolean): void {
  toast.error(
    translate(
      'components.native-chat.rewind.rememberFilesChoiceFailed',
      "Couldn't save your workspace files choice for the next rewind."
    ),
    {
      id: SAVE_FAILED_TOAST_ID,
      action: {
        label: translate('components.native-chat.rewind.rememberFilesChoiceRetry', 'Retry'),
        onClick: () => {
          if (save === latestSave) {
            rememberNativeChatRewindRestoresFiles(restoreFiles)
          }
        }
      }
    }
  )
}
