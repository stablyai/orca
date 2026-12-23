import { FolderGit2 } from 'lucide-react'
import { ProjectGroupHooksSection } from '../repository/hooks/ProjectGroupHooksSection'
import { RepoIconGlyph } from '../../repo/repo-icon'
import { projectGroupHookOwner } from '../../../../../shared/workspace-setup/hooks/workspace-hook-owner'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { showsProjectRuntimeSetting } from '../repository/runtime/project-runtime-setting-visibility'
import { getRepoHostIdentity } from '../../../../../shared/repository/repo-host-identity'
import { getProjectSubPageTitle } from '../repository/project/ProjectSettingsHub'
import { RepositoryPane } from '../repository/RepositoryPane'
import {
  formatProjectHeaderSummary,
  ProjectSettingsOverviewPane
} from '../repository/project/ProjectSettingsOverviewPane'
import { SettingsSection } from '../section-layout/SettingsSection'
import { PROJECT_SETTINGS_SECTION_ID } from '../navigation/settings-navigation-types'
import {
  getSettingsEntryHostSelection,
  getSettingsProjectHostRepo
} from '../navigation/settings-project-list'
import { getSettingsGroupSectionId } from '../navigation/settings-project-tree'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { SettingsRenderContext } from './settings-render-context'

export function renderProjectSettingsSections(
  context: SettingsRenderContext,
  t: Translate = translate
): React.ReactNode {
  const { model, navigation, terminal, view, interactions, actions } = context
  const subPage =
    model.projectSubPage && !model.settingsSearchQuery.trim() ? model.projectSubPage : null
  const projectSettingsBack = {
    label: t('settings.breadcrumb.back', 'Back to {{label}}', {
      label: t('settings.breadcrumb.projectSettings', 'Project Settings')
    }),
    onBack: () => void actions.scrollToSection(PROJECT_SETTINGS_SECTION_ID)
  }
  return (
    <>
      <SettingsSection
        id={PROJECT_SETTINGS_SECTION_ID}
        title={t('settings.breadcrumb.projectSettings', 'Project Settings')}
        description={t(
          'settings.projects.overviewDescription',
          'Choose a project to edit repositories, secrets, hooks and workspace defaults.'
        )}
        searchEntries={navigation.getSectionSearchEntries(PROJECT_SETTINGS_SECTION_ID)}
      >
        {view.isSectionMounted(PROJECT_SETTINGS_SECTION_ID) ? (
          <ProjectSettingsOverviewPane
            projectTree={view.projectTree}
            repoSections={view.repoNavSections}
            repos={model.repos}
            projectByRepoId={navigation.projectByRepoId}
            onSelectSection={(sectionId) => void actions.scrollToSection(sectionId)}
          />
        ) : null}
      </SettingsSection>
      {model.hookSettingsGroups.map((group) => {
        const owner = projectGroupHookOwner(group)
        if (!owner) {
          return null
        }
        const id = getSettingsGroupSectionId(owner.id)
        return (
          <SettingsSection
            key={id}
            id={id}
            back={projectSettingsBack}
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
        const fallbackHostId = model.settingsHostScope
          ? getRuntimeTargetHostId(model.settingsHostScope.target)
          : undefined
        const repo = getSettingsProjectHostRepo(
          settingsProject,
          model.repos,
          hostSelection.hostId,
          hostSelection.setupId,
          fallbackHostId
        )
        if (!repo) {
          return null
        }
        const checkout =
          view.activeProject === settingsProject ? view.activeCheckoutLabel : undefined
        const repoHostIdentity = getRepoHostIdentity(repo)
        const repoHooksState = model.repoHooksMap[repoHostIdentity]
        const project = navigation.projectByRepoId.get(repo.id) ?? settingsProject.project

        const projectTitle = project.displayName

        return (
          <SettingsSection
            key={repoSectionId}
            id={repoSectionId}
            back={
              subPage
                ? {
                    label: t('settings.breadcrumb.back', 'Back to {{label}}', {
                      label: checkout?.label ?? projectTitle
                    }),
                    onBack: () => model.setProjectSubPage(null)
                  }
                : projectSettingsBack
            }
            title={
              subPage ? (
                getProjectSubPageTitle(subPage, t)
              ) : (
                <>
                  {checkout ? (
                    <FolderGit2 className="size-5 shrink-0 text-muted-foreground" aria-hidden />
                  ) : (
                    <RepoIconGlyph
                      repoIcon={repo.repoIcon}
                      color={repo.badgeColor}
                      className="size-6 shrink-0 text-muted-foreground"
                      iconClassName="size-5"
                    />
                  )}
                  <span>{projectTitle}</span>
                </>
              )
            }
            description={
              checkout ? (
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1" title={repo.path}>
                  <RepoIconGlyph
                    repoIcon={repo.repoIcon}
                    color={repo.badgeColor}
                    className="size-4 shrink-0"
                    iconClassName="size-4"
                  />
                  <span className="font-medium text-foreground">{checkout.label}</span>
                  {!checkout.includesHost && <span>{checkout.host}</span>}
                  <span>· {formatProjectHeaderSummary(project, repo, t)}</span>
                </span>
              ) : (
                formatProjectHeaderSummary(project, repo, t)
              )
            }
            searchEntries={navigation.getSectionSearchEntries(repoSectionId)}
          >
            {view.isSectionMounted(repoSectionId) ? (
              // Re-key by host so same-ID hosts cannot inherit drafts/effects.
              <RepositoryPane
                key={repoHostIdentity}
                repo={repo}
                yamlHooks={repoHooksState?.hooks ?? null}
                hasHooksFile={repoHooksState?.hasHooks ?? false}
                hooksInspectionReady={Boolean(repoHooksState)}
                hooksInspectionError={Boolean(repoHooksState?.inspectionError)}
                mayNeedUpdate={repoHooksState?.mayNeedUpdate ?? false}
                updateRepo={model.updateRepo}
                removeProject={() => void model.removeProjectAllHosts(settingsProject.setups)}
                project={project}
                removalSetups={settingsProject.setups}
                // Local projects live on this desktop, whichever host the Settings scope shows.
                isLocalWindowsProject={showsProjectRuntimeSetting(
                  repo,
                  terminal.localWslSupportedPlatform
                )}
                wslAvailable={terminal.localWindowsRuntimeCapabilities.wslAvailable}
                wslDistros={terminal.localWindowsRuntimeCapabilities.wslDistros}
                wslCapabilitiesLoading={terminal.localWindowsRuntimeCapabilities.isLoading}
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
