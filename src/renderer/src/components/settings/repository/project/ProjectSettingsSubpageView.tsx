import { useState } from 'react'
import { ChevronLeft } from 'lucide-react'
import type { OrcaHooks } from '../../../../../../shared/workspace-setup/orca-yaml-hook-types'
import type { Project, ProjectUpdateArgs } from '../../../../../../shared/project/project-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import type { SourceControlAiSettingsPatch } from '../../../../../../shared/source-control/ai/settings/source-control-ai-settings-types'
import { isFolderRepo } from '../../../../../../shared/repository/repo-kind'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import { Label } from '../../../ui/label'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import type { SettingsSearchEntry } from '../../search/settings-search'
import type { RepositoryPaneRepoUpdate } from '../repository-pane-repo-update'
import { getRepositoryIconSectionId } from '../repository-settings-targets'
import { RepositoryIconPicker } from '../identity/RepositoryIconPicker'
import { RepoSettingsDraftInput } from '../RepositorySettingsDraftInput'
import { RepositoryJiraProjectSection } from '../RepositoryJiraProjectSection'
import { RepositorySidebarVisibilitySection } from '../RepositorySidebarVisibilitySection'
import { RepositoryWorkspaceCleanupSection } from '../workspace-cleanup/RepositoryWorkspaceCleanupSection'
import { RepositoryWorktreeDefaultsSection } from '../worktrees/RepositoryWorktreeDefaultsSection'
import { WorktreeSymlinksSection } from '../worktrees/WorktreeSymlinksSection'
import { SparsePresetSettingsSection } from '../worktrees/SparsePresetSettingsSection'
import { RepositoryFormatterSection } from '../RepositoryFormatterSection'
import { RepositoryHostSetupsSection } from '../hosts/RepositoryHostSetupsSection'
import { RepositoryWindowsRuntimeSection } from '../runtime/RepositoryWindowsRuntimeSection'
import { RepositoryAgentTrustSection } from '../RepositoryAgentTrustSection'
import { RepositoryBrowserProfileSection } from '../RepositoryBrowserProfileSection'
import { RepositoryMcpSection } from '../mcp/RepositoryMcpSection'
import { RepositoryForkSyncSection } from '../source-control/RepositoryForkSyncSection'
import { RepositoryGitHubAccountSection } from '../source-control/RepositoryGitHubAccountSection'
import { RepositorySourceControlAiSection } from '../source-control/RepositorySourceControlAiSection'
import type { ProjectRuntimeSessionSummary } from '../runtime/repository-runtime-session-summary'
import { ProjectMembersSection } from './ProjectMembersSection'
import { ProjectEnvVarsSection } from './ProjectEnvVarsSection'
import {
  ProjectSecretConnectorsSection,
  type SecretProviderDialogKind
} from './ProjectSecretConnectorsSection'
import { ProjectSecretsSection } from './ProjectSecretsSection'
import type { ProjectSettingsSubpage } from './ProjectSettingsHub'

type ProjectSettingsSubpageViewProps = {
  subpage: ProjectSettingsSubpage
  repo: Repo
  project: Project | null
  yamlHooks: OrcaHooks | null
  selectedHostId: ExecutionHostId
  selectedProjectSetupId?: string
  settingsSelectionKey?: string
  settingsEntryRepoIds?: ReadonlySet<string>
  settings: GlobalSettings | null
  repoOwnerSettings: GlobalSettings | null
  isLocalWindowsProject: boolean
  wslAvailable: boolean
  wslDistros: string[]
  wslCapabilitiesLoading: boolean
  runtimeSessionSummary: ProjectRuntimeSessionSummary
  hostSetupEntries: SettingsSearchEntry[]
  projectRuntimeEntries: SettingsSearchEntry[]
  sidebarVisibilityEntry: SettingsSearchEntry
  hooksSection: React.ReactNode
  updateSelectedRepo: (repoId: string, updates: RepositoryPaneRepoUpdate) => void | Promise<boolean>
  updateProject?: (
    projectId: string,
    updates: ProjectUpdateArgs['updates']
  ) => void | Promise<unknown>
  writeSourceControlAiSettings?: (patch: SourceControlAiSettingsPatch) => Promise<void>
  refreshRepoWorktrees: (repoId: string) => void | Promise<unknown>
  onBack: () => void
}

export function ProjectSettingsSubpageView(
  props: ProjectSettingsSubpageViewProps
): React.JSX.Element {
  const { subpage, repo, project, yamlHooks, selectedHostId, updateSelectedRepo, updateProject } =
    props
  const t = useTranslate()
  const [openProviderDialog, setOpenProviderDialog] = useState<SecretProviderDialogKind>(null)
  const isFolder = isFolderRepo(repo)
  const projectName = project?.displayName || repo.displayName

  let content: React.ReactNode = null
  switch (subpage) {
    case 'general':
      content = (
        <>
          <SettingsGroup
            title={t('auto.components.settings.RepositoryPane.499a437335', 'Identity')}
            description={t(
              'settings.project.general.identityDesc',
              'Name, icon, and project-wide defaults.'
            )}
          >
            <div data-settings-row="" className="space-y-2 py-3.5">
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
            </div>
            <div
              data-settings-row=""
              className="space-y-2 py-3.5"
              id={getRepositoryIconSectionId(repo.id)}
            >
              <RepositoryIconPicker repo={repo} updateRepo={updateSelectedRepo} />
            </div>
            <RepositoryJiraProjectSection
              key={`${selectedHostId}:${repo.id}`}
              repo={repo}
              updateRepo={updateSelectedRepo}
              forceVisible
            />
          </SettingsGroup>
          <RepositorySidebarVisibilitySection
            repo={repo}
            searchEntry={props.sidebarVisibilityEntry}
            forceVisible
          />
        </>
      )
      break
    case 'members':
      content = (
        <ProjectMembersSection
          repo={repo}
          project={project}
          updateProject={updateProject}
          forceVisible
        />
      )
      break
    case 'secrets':
      content = (
        <>
          <ProjectEnvVarsSection
            key={`env:${project?.id ?? 'none'}`}
            project={project}
            updateProject={updateProject}
            forceVisible
          />
          <ProjectSecretsSection
            key={`secrets:${project?.id ?? 'none'}`}
            project={project}
            yamlHooks={yamlHooks}
            updateProject={updateProject}
            onRequestProviderSetup={(provider) => setOpenProviderDialog(provider)}
            forceVisible
          />
          <ProjectSecretConnectorsSection
            key={`providers:${project?.id ?? 'none'}`}
            project={project}
            updateProject={updateProject}
            openProvider={openProviderDialog}
            onOpenProviderChange={setOpenProviderDialog}
            forceVisible
          />
        </>
      )
      break
    case 'hooks':
      content = (
        <>
          {props.hooksSection}
          <RepositoryWorkspaceCleanupSection
            repo={repo}
            updateRepo={updateSelectedRepo}
            forceVisible
          />
        </>
      )
      break
    case 'worktrees':
      content = (
        <>
          {!isFolder ? (
            <SettingsGroup
              title={t('settings.project.worktrees.defaultsTitle', 'Worktree defaults')}
              description={t(
                'settings.project.worktrees.defaultsDesc',
                'Default branch, directory, and visibility for new worktrees.'
              )}
            >
              <RepositoryWorktreeDefaultsSection
                repo={repo}
                settings={props.repoOwnerSettings}
                updateRepo={updateSelectedRepo}
                refreshRepo={props.refreshRepoWorktrees}
                forceVisible
              />
            </SettingsGroup>
          ) : null}
          {!isFolder && !repo.connectionId ? (
            <WorktreeSymlinksSection repo={repo} updateRepo={updateSelectedRepo} />
          ) : null}
          {!isFolder ? <SparsePresetSettingsSection repoId={repo.id} /> : null}
          <RepositoryFormatterSection repo={repo} updateRepo={updateSelectedRepo} forceVisible />
        </>
      )
      break
    case 'hosts':
      content = !isFolder ? (
        <>
          <RepositoryHostSetupsSection
            repo={repo}
            selectedProjectSetupId={props.selectedProjectSetupId}
            settingsSelectionKey={props.settingsSelectionKey}
            settingsEntryRepoIds={props.settingsEntryRepoIds}
            forceVisible
            searchQuery=""
            searchEntries={props.hostSetupEntries}
          />
          <RepositoryWindowsRuntimeSection
            repo={repo}
            repoDisplayName={repo.displayName}
            project={project}
            settings={props.settings}
            isLocalWindowsProject={props.isLocalWindowsProject}
            wslAvailable={props.wslAvailable}
            wslDistros={props.wslDistros}
            wslCapabilitiesLoading={props.wslCapabilitiesLoading}
            runtimeSessionSummary={props.runtimeSessionSummary}
            updateProject={updateProject}
            forceVisible
            searchQuery=""
            searchEntries={props.projectRuntimeEntries}
          />
        </>
      ) : null
      break
    case 'agents':
      content = (
        <SettingsGroup title={t('settings.project.hub.agents', 'Agent trust & browser')}>
          <RepositoryAgentTrustSection repo={repo} updateRepo={updateSelectedRepo} forceVisible />
          <RepositoryBrowserProfileSection
            repo={repo}
            updateRepo={updateSelectedRepo}
            forceVisible
          />
        </SettingsGroup>
      )
      break
    case 'mcp':
      content = !isFolder ? <RepositoryMcpSection repo={repo} /> : null
      break
    case 'source-control':
      content = !isFolder ? (
        <>
          <SettingsGroup title={t('settings.project.hub.sourceControl', 'Source Control & GitHub')}>
            <RepositoryForkSyncSection repo={repo} updateRepo={updateSelectedRepo} forceVisible />
            <RepositoryGitHubAccountSection
              repo={repo}
              updateRepo={updateSelectedRepo}
              forceVisible
            />
          </SettingsGroup>
          <RepositorySourceControlAiSection
            repo={repo}
            updateRepo={updateSelectedRepo}
            writeSourceControlAiSettings={props.writeSourceControlAiSettings}
          />
        </>
      ) : null
      break
  }

  return (
    <div className="space-y-6">
      <div>
        <Button type="button" variant="ghost" size="sm" onClick={props.onBack}>
          <ChevronLeft className="size-4" />
          {projectName}
        </Button>
      </div>
      <div className="space-y-8">{content}</div>
    </div>
  )
}
