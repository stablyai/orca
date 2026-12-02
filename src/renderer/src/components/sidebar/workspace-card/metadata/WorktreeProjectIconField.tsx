import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { RepoMarkTile, useRepoMarkAppearance } from '@/components/repo/RepoMark'
import { RepositoryIconImageInput } from '@/components/settings/repository/identity/RepositoryIconImageInput'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../../shared/repository/repo-types'

export function WorktreeProjectIconField({
  repo,
  disabled
}: {
  repo: Repo
  disabled: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const appearance = useRepoMarkAppearance(repo)
  const updateRepo = useAppStore((state) => state.updateRepo)
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2.5">
        <RepoMarkTile appearance={appearance} />
        <div className="min-w-0">
          <div className="text-sm font-medium">
            {t('settings.repository.customIcon.title', 'Project icon')}
          </div>
          <p className="text-xs text-muted-foreground">
            {t(
              'settings.repository.customIcon.shared',
              'Saved immediately for all workspaces in this project.'
            )}
          </p>
        </div>
      </div>
      <RepositoryIconImageInput
        disabled={disabled}
        onImage={(repoIcon) =>
          updateRepo(repo.id, { repoIcon }, { hostId: getRepoExecutionHostId(repo) })
        }
      />
    </div>
  )
}
