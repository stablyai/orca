import { useShallow } from 'zustand/react/shallow'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { DocPreviewTrustedDirectory } from '../../../../../shared/document-preview/doc-preview-trusted-directory'
import { Button } from '../../ui/button'
import { Label } from '../../ui/label'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import { getDocPreviewTrustedFoldersSearchEntry } from './doc-preview-trusted-folders-search'
import { useAppStore } from '../../../store/index'
import { useTranslate } from '@/i18n/use-translate'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'

const NO_FOLDERS: readonly DocPreviewTrustedDirectory[] = []

/** Folders are remembered on this computer per serving host; forgetting also withdraws them from open previews. */
export function DocPreviewTrustedFoldersSetting(): React.JSX.Element {
  const t = useTranslate()
  const folders = useAppStore((s) => s.settings?.docPreviewTrustedDirectories) ?? NO_FOLDERS
  const hostLabels = useAppStore(
    useShallow((s) =>
      folders.map((folder) =>
        selectExecutionHostDisplayLabel(s, toRuntimeExecutionHostId(folder.environmentId), { t })
      )
    )
  )
  const searchEntry = getDocPreviewTrustedFoldersSearchEntry()

  return (
    <SearchableSetting id="browser-preview-folders" {...searchEntry} className="space-y-3 py-3">
      <div className="space-y-0.5">
        <Label>{searchEntry.title}</Label>
        <p className="text-xs text-muted-foreground">{searchEntry.description}</p>
      </div>
      {folders.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {t('settings.browser.previewFolders.empty', 'No folders are trusted yet.')}
        </p>
      ) : (
        <div className="rounded-md border border-border/70 px-3">
          {folders.map((folder, index) => (
            <SettingsRow
              key={`${folder.environmentId}\n${folder.directory}\n${folder.requestBase}`}
              label={<span title={folder.directory}>{folder.directory}</span>}
              description={hostLabels[index]}
              control={
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => void window.api.docPreview.forgetTrustedDirectory(folder)}
                >
                  {t('settings.browser.previewFolders.forget', 'Forget')}
                </Button>
              }
            />
          ))}
        </div>
      )}
    </SearchableSetting>
  )
}
