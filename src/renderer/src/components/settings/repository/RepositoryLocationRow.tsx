import { FolderSearch } from 'lucide-react'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../ui/button'
import { Label } from '../../ui/label'
import { getFolderWorkspacePathStatusTitle } from '@/lib/workspace/paths/folder-workspace-path-status'
import {
  isRelocatableLocalRepo,
  useLocateMovedProject
} from '@/lib/workspace/paths/use-locate-moved-project'

type RepositoryLocationRowProps = {
  repo: Repo
}

export function RepositoryLocationRow({ repo }: RepositoryLocationRowProps): React.JSX.Element {
  const t = useTranslate()
  const relocatable = isRelocatableLocalRepo(repo)
  const { pathStatus, isMissing, locating, locate } = useLocateMovedProject(repo, {
    enabled: relocatable
  })
  const statusTitle = isMissing ? getFolderWorkspacePathStatusTitle(pathStatus, t) : null

  return (
    <div data-settings-row="" className="space-y-2 py-3.5">
      <Label>{t('settings.project.location.label', 'Folder location')}</Label>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          <p title={repo.path} className="truncate font-mono text-xs text-muted-foreground">
            {repo.path}
          </p>
          {statusTitle ? (
            <p className="text-xs font-medium text-destructive">{statusTitle}</p>
          ) : null}
        </div>
        {isMissing ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={locating}
            onClick={() => void locate()}
          >
            <FolderSearch className="size-3.5" />
            {locating
              ? t('settings.project.location.locating', 'Locating…')
              : t('settings.project.location.locateFolder', 'Locate folder…')}
          </Button>
        ) : null}
      </div>
    </div>
  )
}
