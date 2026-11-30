import React from 'react'
import { actionToast } from '@/lib/toast/action-toast'
import { Trans } from 'react-i18next'
import { i18n } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'

type SavedInProjectSettingsToastProps = {
  onOpenSettings: () => void
}

function SavedInProjectSettingsToast({
  onOpenSettings
}: SavedInProjectSettingsToastProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <span>
      <Trans
        i18n={i18n}
        defaults={t(
          'auto.components.sidebar.SetupScriptPromptCard.savedInProjectSettings',
          "Saved in this <settings>project's settings</settings>"
        )}
        components={{
          settings: (
            <button
              type="button"
              className="rounded-sm font-medium underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              onClick={onOpenSettings}
            />
          )
        }}
      />
    </span>
  )
}

export function showSavedInProjectSettingsToast(input: {
  onOpenSettings: () => void
  description?: React.ReactNode
}): void {
  // Save confirmation links back to the exact local setup editor just changed.
  actionToast.success(<SavedInProjectSettingsToast onOpenSettings={input.onOpenSettings} />, {
    description: input.description,
    interactiveBody: true
  })
}
