import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import type { NewWorkspaceTarget, Repo } from '../../../../../../shared/repository/repo-types'
import { SettingsSegmentedControl } from '../../form-controls/SettingsFormControls'
import { Button } from '../../../ui/button'
import { Label } from '../../../ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/select'
import { BaseRefPicker } from '../../../source-control/BaseRefPicker'
import { RepoSettingsDraftInput } from '../RepositorySettingsDraftInput'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { useTranslate } from '@/i18n/use-translate'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  effectiveExternalWorktreeVisibility,
  isLegacyRepoForExternalWorktreeVisibility
} from '../../../../../../shared/worktree/visibility/external-worktree-visibility'

type RepositoryWorktreeDefaultsUpdate = Pick<
  Repo,
  'worktreeBasePath' | 'worktreeBaseRef' | 'newWorkspaceTarget'
> & {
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
    let updated = await updateRepo(repo.id, { externalWorktreeVisibility: visibility })
    if (updated === false && visibility === null) {
      updated = await updateRepo(repo.id, { externalWorktreeVisibility: effectiveVisibility })
    }
    if (updated !== false) {
      await refreshRepo(repo.id)
    }
  }
  return (
    <>
      <SearchableSetting
        title={t(
          'auto.components.settings.RepositoryPane.newWorkspaceTarget',
          'New workspaces start in'
        )}
        description={t(
          'auto.components.settings.RepositoryPane.newWorkspaceTargetDescription',
          "Main checkout starts the agent in this project's original folder instead of creating a git worktree."
        )}
        keywords={[repo.displayName, 'new workspace', 'main checkout', 'worktree', 'folder']}
        className="space-y-2 py-3"
        forceVisible={forceVisible}
      >
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <Label className="text-sm font-semibold">
              {t(
                'auto.components.settings.RepositoryPane.newWorkspaceTarget',
                'New workspaces start in'
              )}
            </Label>
            <p className="text-xs text-muted-foreground">
              {t(
                'auto.components.settings.RepositoryPane.newWorkspaceTargetDescription',
                "Main checkout starts the agent in this project's original folder instead of creating a git worktree."
              )}
            </p>
          </div>
          <SettingsSegmentedControl<NewWorkspaceTarget>
            value={repo.newWorkspaceTarget ?? 'worktree'}
            onChange={(value) => void updateRepo(repo.id, { newWorkspaceTarget: value })}
            ariaLabel={t(
              'auto.components.settings.RepositoryPane.newWorkspaceTarget',
              'New workspaces start in'
            )}
            size="sm"
            options={[
              {
                value: 'worktree',
                label: t('auto.components.settings.RepositoryPane.newWorktree', 'New worktree')
              },
              {
                value: 'main-checkout',
                label: t('auto.components.settings.RepositoryPane.mainCheckout', 'Main checkout')
              }
            ]}
          />
        </div>
      </SearchableSetting>

      <SearchableSetting
        title={t('auto.components.settings.RepositoryPane.externalWorktrees', 'External worktrees')}
        description={t(
          'auto.components.settings.RepositoryPane.externalWorktreesDescription',
          'Override whether worktrees created outside Orca appear for this project.'
        )}
        keywords={[repo.displayName, 'external', 'non-Orca', 'visibility', 'sidebar']}
        className="space-y-2 py-3"
        forceVisible={forceVisible}
      >
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <Label className="text-sm font-semibold">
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
            <SelectTrigger size="sm" className="h-8 w-[132px] text-xs">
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
        keywords={[repo.displayName, 'base ref', 'branch']}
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
          onSelect={(ref) => updateRepo(repo.id, { worktreeBaseRef: ref })}
          onUsePrimary={() => updateRepo(repo.id, { worktreeBaseRef: undefined })}
        />
      </SearchableSetting>

      <SearchableSetting
        title={t('auto.components.settings.RepositoryPane.5ff7788414', 'Worktree location')}
        description={t(
          'auto.components.settings.RepositoryPane.e63bb96a9b',
          'Project-specific directory for new worktrees.'
        )}
        keywords={[
          repo.displayName,
          'worktree path',
          'workspace path',
          'directory',
          'relative',
          '../worktrees'
        ]}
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
              onClick={() => updateRepo(repo.id, { worktreeBasePath: undefined })}
            >
              {t('auto.components.settings.RepositoryPane.077dc18a4a', 'Use global')}
            </Button>
          ) : null}
        </div>
        <RepoSettingsDraftInput
          repoId={repo.id}
          storeValue={repo.worktreeBasePath ?? ''}
          placeholder={settings?.workspaceDir ?? ''}
          onTextChange={() => {}}
          onBlur={(e) => {
            const worktreeBasePath = e.currentTarget.value.trim() || undefined
            // Skip unchanged paths because main still prepares the root and may touch the filesystem.
            if (worktreeBasePath === (repo.worktreeBasePath?.trim() || undefined)) {
              return
            }
            updateRepo(repo.id, { worktreeBasePath })
          }}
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
