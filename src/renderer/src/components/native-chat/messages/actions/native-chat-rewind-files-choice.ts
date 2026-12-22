import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'

const SAVE_FAILED_TOAST_ID = 'native-chat-rewind-files-choice-save-failed'
let latestSave = 0

/**
 * Saves the file choice from a confirmed rewind.
 *
 * Why every confirmation writes: dialogs in other chats can be open with an older value, so
 * skipping a write that looks redundant could leave an earlier chat's choice saved last.
 */
export function rememberNativeChatRewindRestoresFiles(restoreFiles: boolean): void {
  const save = ++latestSave
  toast.dismiss(SAVE_FAILED_TOAST_ID)
  void useAppStore
    .getState()
    .updateSettingsOrThrow({ nativeChatRewindRestoresFiles: restoreFiles })
    .catch(() => {
      // A newer confirmation owns the setting now; retrying this one would overwrite it.
      if (save !== latestSave) {
        return
      }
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
    })
}
