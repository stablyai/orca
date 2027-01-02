import { useId, useRef } from 'react'
import { toast } from 'sonner'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { Repo } from '#shared/repository/repo-types'
import { Button } from '../../../ui/button'
import { Label } from '../../../ui/label'
import { runOnFieldLeave } from '../../../ui/run-on-field-leave'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/select'
import { BaseRefPicker } from '../../../source-control/BaseRefPicker'
import { RepoSettingsDraftInput } from '../RepositorySettingsDraftInput'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { getRepositoryGitWorktreeSearchMetadata } from './repository-git-worktree-search-entries'
import { useHostWorkspaceDirectory } from './use-host-workspace-directory'
import { useTranslate } from '@/i18n/use-translate'
import { typedPathForHostOrRefuse } from '@/runtime/hosts/wsl/typed-wsl-host-path-refusal'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import {
  effectiveExternalWorktreeVisibility,
  isLegacyRepoForExternalWorktreeVisibility
} from '#shared/worktree/visibility/external-worktree-visibility'

type RepositoryWorktreeDefaultsUpdate = Pick<Repo, 'worktreeBasePath' | 'worktreeBaseRef'> & {
  externalWorktreeVisibility?: Repo['externalWorktreeVisibility'] | null
}

type RepositoryWorktreeDefaultsSectionProps = {
  repo: Repo
  settings: Pick<GlobalSettings, 'workspaceDir' | 'worktreeVisibilityDefaults'> | null
  updateRepo: (
    repoId: string,
    updates: Partial<RepositoryWorktreeDefaultsUpdate>
  ) => void | Promise<boolean>
  refreshRepo: (repoId: string) => void | Promise<unknown>
  forceVisible: boolean
}

export function RepositoryWorktreeDefaultsSection({
  repo,
  settings,
  updateRepo,
  refreshRepo,
  forceVisible
}: RepositoryWorktreeDefaultsSectionProps): React.JSX.Element {
  const t = useTranslate()
  const selectId = useId()
  const hostWorkspaceDirectory = useHostWorkspaceDirectory(repo, settings)
  const editedLocationRepoRef = useRef<string | null>(null)
  const {
    identity: [externalWorktreesSearch, baseSearch, locationSearch]
  } = getRepositoryGitWorktreeSearchMetadata(repo, t)
  const isLegacyRepo = isLegacyRepoForExternalWorktreeVisibility(repo)
  const globalVisibility =
    settings?.worktreeVisibilityDefaults?.external ?? (isLegacyRepo ? 'show' : 'hide')
  const effectiveVisibility = effectiveExternalWorktreeVisibility(
    repo,
    isLegacyRepo,
    settings?.worktreeVisibilityDefaults
  )
  const updateVisibility = async (value: string): Promise<void> => {
    const visibility = value === 'global' ? null : value === 'show' ? 'show' : 'hide'
    const updated = await updateRepo(repo.id, { externalWorktreeVisibility: visibility })
    if (updated === false) {
      toast.error(
        t(
          'auto.components.sidebar.WorktreeVisibilityDialog.d40d436fc2',
          'Could not update worktree visibility. Try again.'
        )
      )
      return
    }
    await refreshRepo(repo.id)
  }
  const baseLabel = t('auto.components.settings.RepositoryPane.38df44846b', 'Default worktree base')
  const locationLabel = t('auto.components.settings.RepositoryPane.5ff7788414', 'Worktree location')
  const saveField = async (
    updates: Partial<RepositoryWorktreeDefaultsUpdate>,
    field: string
  ): Promise<void> => {
    if ((await updateRepo(repo.id, updates)) === false) {
      // Names both, because the answer can come after its page was left.
      toast.error(t('sessionHistory.settings.saveError', 'Could not save. Try again.'), {
        description: `${repo.displayName} · ${field}`
      })
    }
  }
  const saveLocation = async (text: string): Promise<void> => {
    // Saving makes the host create the folder, so a visit without an edit saves nothing.
    if (editedLocationRepoRef.current !== repo.id) {
      return
    }
    const typed = typedPathForHostOrRefuse(text.trim(), getRepoExecutionHostId(repo))
    if (typed === null) {
      return
    }
    const worktreeBasePath = typed || undefined
    // Skip unchanged paths because main still prepares the root and may touch the filesystem.
    if (worktreeBasePath === (repo.worktreeBasePath?.trim() || undefined)) {
      return
    }
    await saveField({ worktreeBasePath }, locationLabel)
  }
  return (
    <>
      <SearchableSetting
        title={t('auto.components.settings.RepositoryPane.externalWorktrees', 'External worktrees')}
        description={t(
          'auto.components.settings.RepositoryPane.externalWorktreesDescription',
          'Override whether worktrees created outside Orca appear for this project.'
        )}
        keywords={externalWorktreesSearch.keywords}
        className="space-y-2 py-3"
        forceVisible={forceVisible}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 grow basis-40 space-y-1">
            <Label htmlFor={selectId}>
              {t('auto.components.settings.RepositoryPane.externalWorktrees', 'External worktrees')}
            </Label>
            <p className="text-xs text-muted-foreground">
              {repo.externalWorktreeVisibility === undefined
                ? t(
                    'auto.components.settings.RepositoryPane.externalWorktreesInherited',
                    'Using global: {{value0}}',
                    {
                      value0:
                        effectiveVisibility === 'show'
                          ? t('auto.components.settings.RepositoryPane.show', 'Show')
                          : t('auto.components.settings.RepositoryPane.hide', 'Hide')
                    }
                  )
                : t(
                    'auto.components.settings.RepositoryPane.externalWorktreesGlobal',
                    'Global default: {{value0}}',
                    {
                      value0:
                        globalVisibility === 'show'
                          ? t('auto.components.settings.RepositoryPane.show', 'Show')
                          : t('auto.components.settings.RepositoryPane.hide', 'Hide')
                    }
                  )}
            </p>
          </div>
          <Select
            value={repo.externalWorktreeVisibility ?? 'global'}
            onValueChange={(value) => void updateVisibility(value)}
          >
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
              <SelectItem value="show">
                {t('auto.components.settings.RepositoryPane.show', 'Show')}
              </SelectItem>
              <SelectItem value="hide">
                {t('auto.components.settings.RepositoryPane.hide', 'Hide')}
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
      </SearchableSetting>

      <SearchableSetting
        title={t('auto.components.settings.RepositoryPane.38df44846b', 'Default worktree base')}
        description={t(
          'auto.components.settings.RepositoryPane.8984d06520',
          'Default base branch or ref when creating worktrees.'
        )}
        keywords={baseSearch.keywords}
        className="space-y-3 py-3"
        forceVisible={forceVisible}
      >
        <Label className="text-sm font-semibold">
          {t('auto.components.settings.RepositoryPane.38df44846b', 'Default worktree base')}
        </Label>
        <BaseRefPicker
          repoId={repo.id}
          hostId={getRepoExecutionHostId(repo)}
          currentBaseRef={repo.worktreeBaseRef}
          onSelect={(ref) => void saveField({ worktreeBaseRef: ref }, baseLabel)}
          onUsePrimary={() => void saveField({ worktreeBaseRef: undefined }, baseLabel)}
        />
      </SearchableSetting>

      <SearchableSetting
        title={t('auto.components.settings.RepositoryPane.5ff7788414', 'Worktree location')}
        description={t(
          'auto.components.settings.RepositoryPane.e63bb96a9b',
          'Project-specific directory for new worktrees.'
        )}
        keywords={locationSearch.keywords}
        className="space-y-2 py-3"
        forceVisible={forceVisible}
      >
        <div className="flex items-center justify-between gap-3">
          <Label className="text-sm font-semibold">
            {t('auto.components.settings.RepositoryPane.5ff7788414', 'Worktree location')}
          </Label>
          {repo.worktreeBasePath ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => void saveField({ worktreeBasePath: undefined }, locationLabel)}
            >
              {t('auto.components.settings.RepositoryPane.077dc18a4a', 'Use global')}
            </Button>
          ) : null}
        </div>
        <RepoSettingsDraftInput
          repoId={repo.id}
          storeValue={repo.worktreeBasePath ?? ''}
          placeholder={hostWorkspaceDirectory}
          onTextChange={() => {
            editedLocationRepoRef.current = repo.id
          }}
          onBlur={(e) => {
            const field = e.currentTarget
            runOnFieldLeave(field, () => void saveLocation(field.value))
          }}
          onWindowClose={saveLocation}
          className="h-9 text-sm"
        />
        <p className="text-xs text-muted-foreground">
          {t(
            'auto.components.settings.RepositoryPane.15a99d9b9f',
            'Relative paths resolve from this project root.'
          )}
        </p>
      </SearchableSetting>
    </>
  )
}
