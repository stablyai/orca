// @protected-copy: plugin catalog suggestion banner.
import { useEffect, useState } from 'react'
import { Puzzle } from 'lucide-react'
import type { PluginFileTypeHostSuggestion } from '../../../../../preload/api/plugins/plugin-host-api'
import { fileTypeOfPath } from '../../../../../shared/plugins/contributions/plugin-file-type'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { requestPluginPreview } from '@/store/plugins/navigation/plugin-preview-request'
import { pluginDisplayNameFromKey } from '../../plugins/list/plugin-display-name'
import { Button } from '../../ui/button'
import { Collapse } from '@/components/ui/collapse'
import { appStoreActions } from '@/store/actions'

// Why module scope: "Not now" lasts for the session, across tabs and remounts.
const hiddenThisSession = new Set<string>()

/** Offers a catalog plugin for a file type Orca can't open or highlight, or (`editor`) a custom
 *  editor for one it shows as text. Never installs. */
export function PluginFileTypeSuggestion({
  filePath,
  purpose = 'open'
}: {
  filePath: string
  purpose?: 'open' | 'editor'
}): React.JSX.Element {
  const t = useTranslate()
  const fileType = fileTypeOfPath(filePath)
  const settings = useAppStoreKey('settings')
  const updateSettings = appStoreActions.updateSettings
  const [suggestion, setSuggestion] = useState<PluginFileTypeHostSuggestion | null>(null)
  const [hiddenFileType, setHiddenFileType] = useState<string | null>(null)
  const dismissed = settings?.pluginDismissedFileTypes ?? []
  const active =
    fileType !== null &&
    settings?.pluginSystemEnabled === true &&
    settings.pluginFileTypeSuggestions !== false &&
    !dismissed.includes(fileType) &&
    !hiddenThisSession.has(fileType)

  useEffect(() => {
    setSuggestion(null)
    if (!active || !fileType) {
      return
    }
    let current = true
    void window.api.plugins
      .suggestForFileType(fileType, purpose)
      .then((next) => {
        if (current) {
          setSuggestion(next)
        }
      })
      .catch(() => undefined)
    return () => {
      current = false
    }
  }, [active, fileType, purpose])

  const visible = Boolean(active && fileType && hiddenFileType !== fileType && suggestion)
  const [lastDisplayed, setLastDisplayed] = useState<{
    fileType: string
    suggestion: PluginFileTypeHostSuggestion
  } | null>(null)
  if (
    visible &&
    fileType &&
    suggestion &&
    (lastDisplayed?.fileType !== fileType || lastDisplayed.suggestion !== suggestion)
  ) {
    setLastDisplayed({ fileType, suggestion })
  }
  const displayed = visible && fileType && suggestion ? { fileType, suggestion } : lastDisplayed
  const name = displayed
    ? (displayed.suggestion.name ?? pluginDisplayNameFromKey(displayed.suggestion.pluginKey))
    : ''

  return (
    <Collapse open={visible}>
      {displayed ? (
        <div
          role="status"
          className="flex items-center justify-between gap-3 border-b border-border bg-muted/40 px-4 py-2 text-xs"
        >
          <div className="flex min-w-0 items-center gap-2">
            <Puzzle className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 truncate text-foreground">
              {purpose === 'editor'
                ? t(
                    'auto.components.editor.PluginFileTypeSuggestion.editorMessage',
                    'A plugin adds an editor for .{{value0}} files: {{value1}}',
                    { value0: displayed.fileType, value1: name }
                  )
                : t(
                    'auto.components.editor.PluginFileTypeSuggestion.message',
                    'A plugin can open .{{value0}} files: {{value1}}',
                    { value0: displayed.fileType, value1: name }
                  )}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => {
                requestPluginPreview(displayed.suggestion)
                const state = useAppStore.getState()
                state.openSettingsTarget({ pane: 'plugins', repoId: null })
                state.openSettingsPage()
              }}
            >
              {t('auto.components.editor.PluginFileTypeSuggestion.view', 'View plugin')}
            </Button>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => {
                hiddenThisSession.add(displayed.fileType)
                setHiddenFileType(displayed.fileType)
              }}
            >
              {t('auto.components.editor.PluginFileTypeSuggestion.notNow', 'Not now')}
            </Button>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() =>
                void updateSettings({
                  pluginDismissedFileTypes: [...dismissed, displayed.fileType]
                })
              }
            >
              {t(
                'auto.components.editor.PluginFileTypeSuggestion.never',
                "Don't suggest for .{{value0}}",
                { value0: displayed.fileType }
              )}
            </Button>
          </div>
        </div>
      ) : null}
    </Collapse>
  )
}
