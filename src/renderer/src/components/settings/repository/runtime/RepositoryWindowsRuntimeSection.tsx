import { useState } from 'react'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import type { Project, ProjectUpdateArgs } from '../../../../../../shared/project/project-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { SearchableSetting } from '../../section-layout/SearchableSetting'

import { type SettingsSearchEntry, matchesSettingsSearch } from '../../search/settings-search'
import { searchKeywords } from '../../search/settings-search-keywords'
import { ProjectWindowsRuntimeSetting } from './ProjectWindowsRuntimeSetting'
import type { ProjectRuntimeSessionSummary } from './repository-runtime-session-summary'
import { useTranslate } from '@/i18n/use-translate'
import { useWslMoveTargetForRepo } from '../../../wsl-move/wsl-move-entry'
import { WslMoveRuntimeRow } from '../../../wsl-move/WslMoveRuntimeRow'
import { WslDriveProjectGitRow } from '../../../wsl-drive-project/WslDriveProjectGitRow'
import { WslDriveWorktreeMoveNotices } from '../../../wsl-drive-project/WslDriveWorktreeMoveNotice'
import { WslDriveUncConversionRow } from '../../../wsl-drive-project/WslDriveUncConversionRow'
import { useWslHostsAcceptNewWork } from '../../../../runtime/hosts/wsl/use-wsl-hosts-enabled'
import { resolveProjectExecutionRuntime } from '../../../../../../shared/execution-host/project-execution-runtime'
import { projectRunsWindowsGit } from '../../../../../../shared/execution-host/project-runtime-preference'
import { isGitRepoKind } from '../../../../../../shared/repository/repo-kind'

type RepositoryWindowsRuntimeSectionProps = {
  repo?: Pick<Repo, 'id' | 'path' | 'connectionId' | 'executionHostId' | 'kind'>
  repoDisplayName: string
  project: Project | null
  settings: Pick<GlobalSettings, 'localWindowsRuntimeDefault'> | null
  isLocalWindowsProject: boolean
  wslAvailable: boolean
  wslDistros: string[]
  wslCapabilitiesLoading: boolean
  runtimeSessionSummary?: ProjectRuntimeSessionSummary
  updateProject?: (
    projectId: string,
    updates: ProjectUpdateArgs['updates']
  ) => void | Promise<unknown>
  forceVisible: boolean
  searchQuery: string
  searchEntries: SettingsSearchEntry[]
}

export function RepositoryWindowsRuntimeSection({
  repo,
  repoDisplayName,
  project,
  settings,
  isLocalWindowsProject,
  wslAvailable,
  wslDistros,
  wslCapabilitiesLoading,
  runtimeSessionSummary,
  updateProject,
  forceVisible,
  searchQuery,
  searchEntries
}: RepositoryWindowsRuntimeSectionProps): React.JSX.Element | null {
  const t = useTranslate()
  // For a WSL project with a host, the runtime toggle becomes "Move project".
  // A mapped-drive project keeps its runtime toggle; its move is on the project menu. Swapping the
  // toggle out once the drive lookup answers would make the setting jump.
  const resolvedMoveTarget = useWslMoveTargetForRepo(repo)
  const wslMoveDistro = resolvedMoveTarget?.viaMappedDrive ? null : resolvedMoveTarget?.distro
  // The drive-path conversion ships with WSL hosts; serve-only, a live block or the setting off hide its offers, as main
  // refuses them. A project already on Git for Windows still shows that state.
  const d1cAvailable = useWslHostsAcceptNewWork()
  const [noticeReads, setNoticeReads] = useState(0)
  if (!settings || !project || !updateProject || !isLocalWindowsProject) {
    return null
  }

  return (
    <SearchableSetting
      title={t('auto.components.settings.RepositoryPane.41ccd99b57', 'Project runtime')}
      description={t(
        'settings.repository.projectRuntimeWhere',
        'Choose where this project’s terminals and agents run.'
      )}
      keywords={searchKeywords(
        [
          repoDisplayName,
          ['auto.components.settings.repository.search.runtime', 'runtime'],
          ['auto.components.settings.repository.search.execution', 'execution'],
          ['auto.components.settings.repository.search.windowsHost', 'windows host'],
          ['auto.components.settings.repository.search.wsl', 'wsl'],
          ['auto.components.settings.repository.search.distro', 'distro'],
          ['auto.components.settings.repository.search.agentRuntime', 'agent runtime'],
          ['auto.components.settings.repository.search.skillRuntime', 'skill runtime']
        ],
        t
      )}
      className="space-y-3"
      forceVisible={forceVisible || matchesSettingsSearch(searchQuery, searchEntries)}
    >
      {wslMoveDistro && repo ? (
        <WslMoveRuntimeRow distro={wslMoveDistro} repoId={repo.id} />
      ) : (
        <ProjectWindowsRuntimeSetting
          project={project}
          settings={settings}
          isLocalWindowsProject={isLocalWindowsProject}
          wslAvailable={wslAvailable}
          wslDistros={wslDistros}
          wslCapabilitiesLoading={wslCapabilitiesLoading}
          runtimeSessionSummary={runtimeSessionSummary}
          updateProject={updateProject}
        />
      )}
      {repo && isGitRepoKind(repo) && !wslCapabilitiesLoading ? (
        <WslDriveProjectGitRow
          projectId={project.id}
          repoIds={project.sourceRepoIds}
          repoPath={repo.path}
          acceptsNewWork={d1cAvailable}
          runsWindowsGit={projectRunsWindowsGit(project)}
          resolution={resolveProjectExecutionRuntime({
            appPlatform: 'win32',
            projectId: project.id,
            projectRuntimePreference: project.localWindowsRuntimePreference,
            globalWindowsRuntimeDefault: settings.localWindowsRuntimeDefault,
            wslAvailable,
            availableWslDistros: wslDistros
          })}
          updateProject={updateProject}
          onMoveResultCleared={() => setNoticeReads((reads) => reads + 1)}
        />
      ) : null}
      <WslDriveWorktreeMoveNotices
        key={`${project.id}:${noticeReads}`}
        projectId={project.id}
        runsWindowsGit={projectRunsWindowsGit(project)}
      />
      {d1cAvailable && repo ? <WslDriveUncConversionRow repo={repo} /> : null}
    </SearchableSetting>
  )
}
