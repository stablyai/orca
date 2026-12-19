import type { Project, ProjectUpdateArgs } from '../../../../../shared/project/project-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { isFolderRepo } from '../../../../../shared/repository/repo-kind'
import { useTranslate } from '@/i18n/use-translate'
import { Label } from '../../ui/label'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import type { SettingsSearchEntry } from '../search/settings-search'
import { searchKeywords } from '../search/settings-search-keywords'
import type { RepositoryPaneRepoUpdate } from './repository-pane-repo-update'
import { getRepositoryIconSectionId } from './repository-settings-targets'
import { RepositoryIconPicker } from './identity/RepositoryIconPicker'
import { RepoSettingsDraftInput } from './RepositorySettingsDraftInput'
import { RepositoryLocationRow } from './RepositoryLocationRow'
import { RepositoryJiraProjectSection } from './RepositoryJiraProjectSection'
import { RepositoryAgentTrustSection } from './RepositoryAgentTrustSection'
import { RepositoryBrowserProfileSection } from './RepositoryBrowserProfileSection'
import { RepositoryWindowsRuntimeSection } from './runtime/RepositoryWindowsRuntimeSection'
import { RepositoryForkSyncSection } from './source-control/RepositoryForkSyncSection'
import { RepositoryGitHubAccountSection } from './source-control/RepositoryGitHubAccountSection'
import { RepositoryWorktreeDefaultsSection } from './worktrees/RepositoryWorktreeDefaultsSection'
import type { ProjectRuntimeSessionSummary } from './runtime/repository-runtime-session-summary'

type RepositoryIdentitySearchRowsProps = {
  repo: Repo
  project: Project | null
  selectedHostId: ExecutionHostId
  searchQuery: string
  forceVisible: boolean
  settings: GlobalSettings | null
  repoOwnerSettings: GlobalSettings | null
  isLocalWindowsProject: boolean
  wslAvailable: boolean
  wslDistros: string[]
  wslCapabilitiesLoading: boolean
  runtimeSessionSummary: ProjectRuntimeSessionSummary
  projectRuntimeEntries: SettingsSearchEntry[]
  updateSelectedRepo: (repoId: string, updates: RepositoryPaneRepoUpdate) => void | Promise<boolean>
  updateProject?: (
    projectId: string,
    updates: ProjectUpdateArgs['updates']
  ) => void | Promise<unknown>
  refreshRepoWorktrees: (repoId: string) => void | Promise<unknown>
}

export function RepositoryIdentitySearchRows(
  props: RepositoryIdentitySearchRowsProps
): React.JSX.Element {
  const { repo, selectedHostId, forceVisible, updateSelectedRepo } = props
  const t = useTranslate()
  const isFolder = isFolderRepo(repo)
  return (
    <>
      <SearchableSetting
        title={t('auto.components.settings.RepositoryPane.07deadaa00', 'Display name')}
        description={t(
          'auto.components.settings.RepositoryPane.b0a0c14a1c',
          'Project-specific display details for the sidebar and tabs.'
        )}
        keywords={searchKeywords(
          [
            repo.displayName,
            repo.path,
            {
              key: 'auto.components.settings.repository.search.92af66c7ce',
              fallback: 'project name'
            },
            {
              key: 'auto.components.settings.repository.search.cd73b976d7',
              fallback: 'repository name'
            }
          ],
          t
        )}
        className="space-y-2 py-3"
        forceVisible={forceVisible}
      >
        <Label htmlFor={`repo-display-name-${repo.id}`} className="text-sm font-semibold">
          {t('auto.components.settings.RepositoryPane.07deadaa00', 'Display name')}
        </Label>
        <RepoSettingsDraftInput
          id={`repo-display-name-${repo.id}`}
          repoId={repo.id}
          storeValue={repo.displayName}
          onTextChange={(text) => updateSelectedRepo(repo.id, { displayName: text })}
          className="h-9 text-sm"
        />
      </SearchableSetting>

      <SearchableSetting
        title={t('settings.project.location.label', 'Folder location')}
        description={repo.path}
        keywords={searchKeywords(
          [
            repo.displayName,
            repo.path,
            { key: 'settings.project.location.label', fallback: 'Folder location' },
            { key: 'auto.components.settings.general.search.fb4f338a3d', fallback: 'path' }
          ],
          t
        )}
        className="py-0"
        forceVisible={forceVisible}
      >
        <RepositoryLocationRow repo={repo} />
      </SearchableSetting>

      <SearchableSetting
        title={t('auto.components.settings.RepositoryPane.e856e61455', 'Project icon')}
        description={t(
          'auto.components.settings.RepositoryPane.e641c359de',
          'Project icon and color used in the sidebar and tabs.'
        )}
        keywords={searchKeywords(
          [
            repo.displayName,
            repo.path,
            {
              key: 'auto.components.settings.repository.search.6438a94c63',
              fallback: 'project icon'
            },
            {
              key: 'auto.components.settings.repository.search.b2546efab5',
              fallback: 'repository icon'
            },
            { key: 'auto.components.settings.repository.search.8d045419b1', fallback: 'color' },
            { key: 'auto.components.settings.repository.search.c1075178cf', fallback: 'badge' },
            { key: 'auto.components.settings.repository.search.1e73e840ff', fallback: 'emoji' },
            { key: 'auto.components.settings.repository.search.27733eb6c1', fallback: 'favicon' }
          ],
          t
        )}
        className="space-y-2 py-3"
        id={getRepositoryIconSectionId(repo.id)}
        forceVisible={forceVisible}
      >
        <RepositoryIconPicker repo={repo} updateRepo={updateSelectedRepo} />
      </SearchableSetting>

      <RepositoryJiraProjectSection
        key={`${selectedHostId}:${repo.id}`}
        repo={repo}
        updateRepo={updateSelectedRepo}
        forceVisible={forceVisible}
      />
      <RepositoryAgentTrustSection
        repo={repo}
        updateRepo={updateSelectedRepo}
        forceVisible={forceVisible}
      />
      <RepositoryBrowserProfileSection
        repo={repo}
        updateRepo={updateSelectedRepo}
        forceVisible={forceVisible}
      />

      <RepositoryWindowsRuntimeSection
        repo={repo}
        repoDisplayName={repo.displayName}
        project={props.project}
        settings={props.settings}
        isLocalWindowsProject={props.isLocalWindowsProject}
        wslAvailable={props.wslAvailable}
        wslDistros={props.wslDistros}
        wslCapabilitiesLoading={props.wslCapabilitiesLoading}
        runtimeSessionSummary={props.runtimeSessionSummary}
        updateProject={props.updateProject}
        forceVisible={forceVisible}
        searchQuery={props.searchQuery}
        searchEntries={props.projectRuntimeEntries}
      />
      {!isFolder ? (
        <>
          <RepositoryForkSyncSection
            repo={repo}
            updateRepo={updateSelectedRepo}
            forceVisible={forceVisible}
          />
          <RepositoryGitHubAccountSection
            repo={repo}
            updateRepo={updateSelectedRepo}
            forceVisible={forceVisible}
          />
          <RepositoryWorktreeDefaultsSection
            repo={repo}
            settings={props.repoOwnerSettings}
            updateRepo={updateSelectedRepo}
            refreshRepo={props.refreshRepoWorktrees}
            forceVisible={forceVisible}
          />
        </>
      ) : null}
    </>
  )
}
