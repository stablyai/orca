import { toast, type ExternalToast } from 'sonner'
import type { HookSettingsChange } from '#shared/workspace-setup/orca-yaml-hook-types'
import { translate } from '@/i18n/i18n'
import { copyClipboardText } from '@/lib/clipboard/copy-clipboard-text'
import { getLocalHookFields } from './repository-hook-settings-draft'

/** One message per script: typing on while saves keep failing updates it instead of adding more. */
function changedScripts(ownerId: string, { setupScript, archiveScript }: HookSettingsChange) {
  const [setup, archive] = getLocalHookFields()
  return [
    { id: `unsaved-hook-script:${ownerId}:setup`, description: setup.label, text: setupScript },
    {
      id: `unsaved-hook-script:${ownerId}:archive`,
      description: archive.label,
      text: archiveScript
    }
  ].filter(({ text }) => text !== undefined)
}

/** For the save error: the field can go back to the stored script, so the message keeps the typed one. */
export function copyUnsavedHookScripts(
  ownerId: string,
  change: HookSettingsChange
): (ExternalToast | undefined)[] {
  const messages = changedScripts(ownerId, change).flatMap(({ id, description, text }) =>
    text?.trim()
      ? {
          id,
          description,
          duration: 60_000,
          action: {
            label: translate('editor.recoveredText.copyText', 'Copy text'),
            onClick: (event: React.MouseEvent) => {
              event.preventDefault()
              void copyClipboardText({
                text,
                successMessage: translate('editor.recoveredText.copied', 'Copied'),
                failureMessage: translate(
                  'editor.recoveredText.copyFailed',
                  "Couldn't copy the text"
                )
              })
            }
          }
        }
      : []
  )
  return messages.length > 0 ? messages : [undefined]
}

/** After a later save works, the error says so but keeps its text: it can be the only copy. */
export function markHookScriptsSaved(
  ownerId: string,
  name: string,
  saved: HookSettingsChange
): void {
  for (const { id, description } of changedScripts(ownerId, saved)) {
    if (toast.getToasts().some((shown) => shown.id === id)) {
      toast.success(
        translate(
          'components.settings.repositoryHooks.savedLater',
          'A later save in {{name}} worked. The text that failed before can still be copied.',
          { name }
        ),
        { id, description }
      )
    }
  }
}
