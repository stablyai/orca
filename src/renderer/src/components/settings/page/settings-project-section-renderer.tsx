import { ProjectGroupHooksSection } from '../repository/hooks/ProjectGroupHooksSection'
import { RepoIconGlyph } from '../../repo/repo-icon'
import { projectGroupHookOwner } from '../../../../../shared/workspace-setup/hooks/workspace-hook-owner'
import {
  getRepoExecutionHostId,
  isRepoOnCatalogHost,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../shared/execution-host/execution-host'
import { getRepoHostIdentity } from '../../../../../shared/repository/repo-host-identity'
import { isFolderRepo } from '../../../../../shared/repository/repo-kind'
import type { Project } from '../../../../../shared/project/project-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { RepositoryPane } from '../repository/RepositoryPane'
import { RepositoryLocateFolderAction } from '../repository/RepositoryLocateFolderAction'
import { SettingsSection } from '../section-layout/SettingsSection'
import {
  getSettingsEntryHostSelection,
  getSettingsProjectHostRepo,
  getSettingsProjectSelectedSetup
} from '../navigation/settings-project-list'
import { RepositoryCheckoutsSection } from '../repository/hosts/RepositoryHostSetupsSection'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { SettingsRenderContext } from './settings-render-context'

function formatProjectHeaderSummary(project: Project, repo: Repo, t: Translate): string {
  const members = project.members
  if (members && members.length > 0) {
    const repoCount = members.filter((member) => member.kind === 'git').length
    const folderCount = members.length - repoCount
    const parts: string[] = []
    if (repoCount > 0) {
      parts.push(
        t('settings.project.header.repoCount', '{{count}} repositories', {
          count: repoCount,
          defaultValue_one: '{{count}} repository'
        })
      )
    }
    if (folderCount > 0) {
      parts.push(
        t('settings.project.header.folderCount', '{{count}} folders', {
          count: folderCount,
          defaultValue_one: '{{count}} folder'
        })
      )
    }
    return parts.join(' · ')
  }
  return isFolderRepo(repo)
    ? t('settings.project.header.folderCount', '{{count}} folders', {
        count: 1,
        defaultValue_one: '{{count}} folder'
      })
    : t('settings.project.header.repoCount', '{{count}} repositories', {
        count: 1,
        defaultValue_one: '{{count}} repository'
      })
}

export function renderProjectSettingsSections(
  context: SettingsRenderContext,
  t: Translate = translate
): React.ReactNode {
  const { model, navigation, terminal, view, interactions } = context
  return (
    <>
      {model.hookSettingsGroups.map((group) => {
        const owner = projectGroupHookOwner(group)
        if (!owner) {
          return null
        }
        const id = `group-${encodeURIComponent(owner.id)}`
        return (
          <SettingsSection
            key={id}
            id={id}
            title={group.settingsLabel ?? group.name}
            description={owner.path}
            searchEntries={navigation.getSectionSearchEntries(id)}
          >
            {view.isSectionMounted(id) ? (
              <ProjectGroupHooksSection key={owner.id} group={group} />
            ) : null}
          </SettingsSection>
        )
      })}
      {model.settingsProjectList.map((settingsProject) => {
        const repoSectionId = `repo-${settingsProject.representativeRepoId}`
        const hostSelection = getSettingsEntryHostSelection(
          settingsProject,
          model.settingsProjectHostSelection,
          model.settingsProjectSetupSelection
        )
        const selectedSetup = getSettingsProjectSelectedSetup(
          settingsProject.setups,
          hostSelection.hostId,
          hostSelection.setupId
        )
        const repo = getSettingsProjectHostRepo(
          settingsProject,
          model.repos,
          hostSelection.hostId,
          hostSelection.setupId
        )
        if (!repo) {
          return null
        }
        const repoHostIdentity = getRepoHostIdentity(repo)
        const repoHooksState = model.repoHooksMap[repoHostIdentity]
        const project = navigation.projectByRepoId.get(repo.id) ?? settingsProject.project

        const projectTitle = project.displayName

        return (
          <SettingsSection
            key={repoSectionId}
            id={repoSectionId}
            title={
              <>
                <RepoIconGlyph
                  repoIcon={repo.repoIcon}
                  color={repo.badgeColor}
                  className="size-6 shrink-0 text-muted-foreground"
                  iconClassName="size-5"
                />
                <span>{projectTitle}</span>
              </>
            }
            description={
              <>
                {formatProjectHeaderSummary(project, repo, t)}
                {view.isSectionMounted(repoSectionId) &&
                isFolderRepo(repo) &&
                isRepoOnCatalogHost(repo) &&
                selectedSetup ? (
                  <RepositoryLocateFolderAction repo={repo} setupId={selectedSetup.id} />
                ) : null}
              </>
            }
            searchEntries={navigation.getSectionSearchEntries(repoSectionId)}
          >
            {view.isSectionMounted(repoSectionId) && !isFolderRepo(repo) && selectedSetup ? (
              <RepositoryCheckoutsSection
                repo={repo}
                setups={settingsProject.setups}
                selectedSetup={selectedSetup}
                selectionKey={settingsProject.selectionKey}
                removeCheckout={(setup) => model.removeProjectAllHosts([setup])}
                searchQuery={model.settingsSearchQuery}
              />
            ) : null}
            {view.isSectionMounted(repoSectionId) ? (
              // Re-key by host so same-ID hosts cannot inherit drafts/effects.
              <RepositoryPane
                key={repoHostIdentity}
                repo={repo}
                yamlHooks={repoHooksState?.hooks ?? null}
                hasHooksFile={repoHooksState?.hasHooks ?? false}
                hooksInspectionReady={Boolean(repoHooksState)}
                mayNeedUpdate={repoHooksState?.mayNeedUpdate ?? false}
                updateRepo={model.updateRepo}
                removeProject={() => void model.removeProjectAllHosts(settingsProject.setups)}
                project={project}
                removalSetups={settingsProject.setups}
                isLocalWindowsProject={
                  getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID &&
                  terminal.isWindowsTerminalHost
                }
                wslAvailable={terminal.windowsTerminalCapabilities.wslAvailable}
                wslDistros={terminal.windowsTerminalCapabilities.wslDistros}
                wslCapabilitiesLoading={terminal.windowsTerminalCapabilities.isLoading}
                updateProject={(projectId, updates) =>
                  model.updateProject(projectId, updates, getRepoExecutionHostId(repo))
                }
                writeSourceControlAiSettings={interactions.writeSourceControlAiSettings}
                subPage={model.projectSubPage}
                onSubPageChange={model.setProjectSubPage}
              />
            ) : null}
          </SettingsSection>
        )
      })}
    </>
  )
}
