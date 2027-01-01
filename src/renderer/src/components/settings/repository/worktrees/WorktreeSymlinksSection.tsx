import type { Repo } from '#shared/repository/repo-types'
import { WorktreeSharedPathList } from '@/components/settings/repository/worktrees/WorktreeSharedPathList'
import { WorktreeSharedPathPicker } from '@/components/settings/repository/worktrees/WorktreeSharedPathPicker'
import {
  useWorktreeSharedPaths,
  type UpdateRepoPaths
} from '@/components/settings/repository/worktrees/use-worktree-shared-paths'
import { useTranslate } from '@/i18n/use-translate'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { getRepositoryGitWorktreeSearchMetadata } from './repository-git-worktree-search-entries'

export function WorktreeSymlinksSection({
  repo,
  updateRepo
}: {
  repo: Repo
  updateRepo: UpdateRepoPaths
}): React.JSX.Element {
  const t = useTranslate()
  const [sharedPathsSearch] = getRepositoryGitWorktreeSearchMetadata(repo, t).sharedPaths
  const { paths, remove, saving, saveFailed, picker } = useWorktreeSharedPaths(repo, updateRepo)

  return (
    <SearchableSetting
      title={t(
        'auto.components.settings.WorktreeSymlinksSection.a995ebf5ab',
        'Worktree shared paths'
      )}
      description={t(
        'auto.components.settings.WorktreeSymlinksSection.b07ef5a8b6',
        'Paths to materialize from the primary checkout into newly created worktrees.'
      )}
      keywords={sharedPathsSearch.keywords}
    >
      <SettingsGroup
        wrapAction
        title={t(
          'auto.components.settings.WorktreeSymlinksSection.a995ebf5ab',
          'Worktree shared paths'
        )}
        description={t(
          'auto.components.settings.WorktreeSymlinksSection.7ff265071d',
          'On macOS, new worktrees copy these paths using APFS clones when possible. Otherwise, they link to the primary checkout.'
        )}
        action={<WorktreeSharedPathPicker picker={picker} paths={paths} saving={saving} />}
      >
        {paths.length === 0 ? (
          <div className="py-4 text-sm text-muted-foreground">
            {t(
              'auto.components.settings.WorktreeSymlinksSection.31ebab5403',
              'No shared paths configured for this repository.'
            )}
          </div>
        ) : (
          <WorktreeSharedPathList paths={paths} saving={saving} onRemove={remove} />
        )}
        {saveFailed ? (
          <p role="alert" className="px-4 pb-3 text-xs text-destructive">
            {t('sessionHistory.settings.saveError', 'Could not save. Try again.')}
          </p>
        ) : null}
      </SettingsGroup>
    </SearchableSetting>
  )
}
