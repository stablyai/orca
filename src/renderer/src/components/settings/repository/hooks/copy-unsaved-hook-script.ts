import type { ExternalToast } from 'sonner'
import type { HookSettingsChange } from '#shared/workspace-setup/orca-yaml-hook-types'
import { translate } from '@/i18n/i18n'
import { copyClipboardText } from '@/lib/clipboard/copy-clipboard-text'

/** For the save error: the field can go back to the stored script, so the message keeps the typed one. */
export function copyUnsavedHookScript(
  ownerId: string,
  { setupScript, archiveScript }: HookSettingsChange
): ExternalToast | undefined {
  const text = [setupScript, archiveScript].filter((script) => script?.trim()).join('\n\n')
  return text
    ? {
        // Typing on while saves keep failing updates one message instead of adding more.
        id: `unsaved-hook-script:${ownerId}:${Boolean(setupScript)}:${Boolean(archiveScript)}`,
        duration: 60_000,
        action: {
          label: translate('editor.recoveredText.copyText', 'Copy text'),
          onClick: (event) => {
            event.preventDefault()
            void copyClipboardText({
              text,
              successMessage: translate('editor.recoveredText.copied', 'Copied'),
              failureMessage: translate('editor.recoveredText.copyFailed', "Couldn't copy the text")
            })
          }
        }
      }
    : undefined
}
