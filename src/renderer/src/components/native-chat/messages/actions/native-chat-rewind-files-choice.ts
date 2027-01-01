import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'

const SAVE_FAILED_TOAST_ID = 'native-chat-rewind-files-choice-save-failed'
let latestSave = 0
// The latest confirmed choice, until the store holds it or another window changes the setting.
// Another settings write can skip this save's own publish, which leaves the store behind.
let pending: boolean | null = null
let stopWatching: (() => void) | null = null

/** The choice a newly opened dialog starts from: a confirmation the store lacks wins over settings. */
export function nativeChatRewindRestoresFilesStart(saved: boolean): boolean {
  return pending ?? saved
}

function forgetPending(): void {
  pending = null
  stopWatching?.()
  stopWatching = null
}

/** Keeps the saved value from main's reply; a later save in another window arrives as a change event. */
function keepUntilChangedElsewhere(stored: boolean): void {
  pending = stored
  stopWatching = window.api.settings.onChanged((updates) => {
    if ('nativeChatRewindRestoresFiles' in updates) {
      forgetPending()
    }
  })
}

/**
 * Saves the file choice from a confirmed rewind.
 *
 * Why every confirmation writes: dialogs in other chats can be open with an older value, so
 * skipping a write that looks redundant could leave an earlier chat's choice saved last.
 */
export function rememberNativeChatRewindRestoresFiles(restoreFiles: boolean): void {
  const save = ++latestSave
  forgetPending()
  pending = restoreFiles
  toast.dismiss(SAVE_FAILED_TOAST_ID)
  void useAppStore
    .getState()
    .updateSettingsOrThrow({ nativeChatRewindRestoresFiles: restoreFiles }, (reply) => {
      if (save === latestSave) {
        keepUntilChangedElsewhere(reply.nativeChatRewindRestoresFiles ?? restoreFiles)
      }
    })
    .then(
      () => {
        const { settings } = useAppStore.getState()
        if (save === latestSave && settings?.nativeChatRewindRestoresFiles === pending) {
          forgetPending()
        }
      },
      () => {
        // A newer confirmation owns the setting now; retrying this one would overwrite it.
        if (save !== latestSave) {
          return
        }
        // New dialogs fall back to the saved value, which is what the next rewind will remember.
        forgetPending()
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
