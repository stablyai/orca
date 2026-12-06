import { Button } from '../../ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { getFolderWorkspacePathStatusTitle } from '@/lib/workspace/paths/folder-workspace-path-status'
import {
  canLocateMovedFolder,
  LOCATE_MOVED_FOLDER_FIELDS,
  useLocateMovedFolder
} from '@/lib/workspace/paths/use-locate-moved-folder'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { Repo } from '../../../../../shared/repository/repo-types'

export function RepositoryLocateFolderAction({
  repo,
  setupId
}: {
  repo: Repo
  setupId: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const locatable = useAppStoreFields(LOCATE_MOVED_FOLDER_FIELDS, (state) =>
    canLocateMovedFolder(state, repo)
  )
  const { staleStatus, locating, locate } = useLocateMovedFolder(
    locatable ? { rootPath: repo.path, setupId } : null
  )

  if (!staleStatus) {
    return null
  }

  return (
    <span className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2">
      <span>{getFolderWorkspacePathStatusTitle(staleStatus, t)}</span>
      <Button type="button" variant="outline" size="sm" disabled={locating} onClick={locate}>
        {t('settings.repository.locateFolder', 'Locate folder…')}
      </Button>
    </span>
  )
}
