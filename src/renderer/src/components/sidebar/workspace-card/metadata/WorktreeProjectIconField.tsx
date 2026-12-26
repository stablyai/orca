import { appStoreActions } from '@/store/actions'
import { useTranslate } from '@/i18n/use-translate'
import { RepoMarkTile, useRepoMarkAppearance } from '@/components/repo/RepoMark'
import { RepositoryIconImageInput } from '@/components/settings/repository/identity/RepositoryIconImageInput'
import { repoIconChoiceKey } from '../../../../../../shared/repository/appearance/repo-icon'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../../shared/repository/repo-types'

export function WorktreeProjectIconField({
  repo,
  disabled,
  onBusyChange
}: {
  repo: Repo
  disabled: boolean
  onBusyChange?: (busy: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const appearance = useRepoMarkAppearance(repo)
  return (
    // Scoped paste host, so an image paste in the notes textarea cannot set the project icon.
    <div className="space-y-2" data-project-icon-paste="">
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
        iconRevision={repoIconChoiceKey(repo.repoIcon)}
        onBusyChange={onBusyChange}
        onImage={(repoIcon) =>
          appStoreActions.updateRepo(
            repo.id,
            { repoIcon },
            { hostId: getRepoExecutionHostId(repo) }
          )
        }
      />
    </div>
  )
}
