import { useId } from 'react'
import { toast } from 'sonner'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { Label } from '../../../ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/select'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { getRepositoryGitWorktreeSearchMetadata } from './repository-git-worktree-search-entries'
import { useTranslate } from '@/i18n/use-translate'

type RepositoryNestWorkspacesSettingProps = {
  repo: Repo
  updateRepo: (
    repoId: string,
    updates: { nestWorkspaces: boolean | null }
  ) => void | Promise<boolean>
  forceVisible: boolean
}

export function RepositoryNestWorkspacesSetting({
  repo,
  updateRepo,
  forceVisible
}: RepositoryNestWorkspacesSettingProps): React.JSX.Element {
  const t = useTranslate()
  const selectId = useId()
  const {
    nestWorkspaces: [search]
  } = getRepositoryGitWorktreeSearchMetadata(repo, t)
  const value = repo.nestWorkspaces === undefined ? 'global' : repo.nestWorkspaces ? 'on' : 'off'
  const update = async (next: string): Promise<void> => {
    const saved = await updateRepo(repo.id, {
      nestWorkspaces: next === 'global' ? null : next === 'on'
    })
    if (saved === false) {
      toast.error(
        t(
          'auto.components.settings.RepositoryPane.folderPerProjectFailed',
          'Could not change Folder per project. The host may need a newer version of Orca.'
        )
      )
    }
  }
  return (
    <SearchableSetting
      title={search.title}
      description={search.description}
      keywords={search.keywords}
      className="space-y-2 py-3"
      forceVisible={forceVisible}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 grow basis-40 space-y-1">
          <Label htmlFor={selectId}>{search.title}</Label>
          <p className="text-xs text-muted-foreground">{search.description}</p>
        </div>
        <Select value={value} onValueChange={(next) => void update(next)}>
          <SelectTrigger
            id={selectId}
            size="sm"
            className="h-auto! min-h-8 max-w-full text-left whitespace-normal min-w-[132px]"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="global">
              {t('auto.components.settings.RepositoryPane.useGlobal', 'Use global')}
            </SelectItem>
            <SelectItem value="on">
              {t('auto.components.settings.RepositoryPane.folderPerProjectOn', 'On')}
            </SelectItem>
            <SelectItem value="off">
              {t('auto.components.settings.RepositoryPane.folderPerProjectOff', 'Off')}
            </SelectItem>
          </SelectContent>
        </Select>
      </div>
    </SearchableSetting>
  )
}
