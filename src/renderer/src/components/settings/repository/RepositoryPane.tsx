import { useCallback, useState } from 'react'
import type { OrcaHooks } from '../../../../../shared/workspace-setup/orca-yaml-hook-types'
import type {
  Project,
  ProjectHostSetup,
  ProjectUpdateArgs
} from '../../../../../shared/project/project-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { SourceControlAiSettingsPatch } from '../../../../../shared/source-control/ai/settings/source-control-ai-settings-types'
import { getRepoKindLabel, isFolderRepo } from '../../../../../shared/repository/repo-kind'
import { useFolderSetupSupport } from '@/lib/workspace/creation/setup/folder-setup-support'
// oxfmt-ignore
import { getRepoExecutionHostId, LOCAL_EXECUTION_HOST_ID, type ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { useShallow } from '@/store/shallow'
import { getRepoHostIdentity } from '#shared/repository/repo-host-identity'
import { RepositoryHooksSection } from './hooks/RepositoryHooksSection'
import type { UpdateHookSettings } from './hooks/use-repository-hook-settings-draft'
import { RepositoryMcpSection } from './mcp/RepositoryMcpSection'
import { WorktreeSymlinksSection } from './worktrees/WorktreeSymlinksSection'
import { SparsePresetSettingsSection } from './worktrees/SparsePresetSettingsSection'
import { RepositorySourceControlAiSection } from './source-control/RepositorySourceControlAiSection'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { RepositorySidebarVisibilitySection } from './RepositorySidebarVisibilitySection'
import { RepositoryRemoveProjectSection } from './RepositoryRemoveProjectSection'
import { matchesSettingsSearch } from '../search/settings-search'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getRepositoryPaneSearchMetadata } from './repository-search'
import type { RepositoryPaneRepoUpdate } from './repository-pane-repo-update'
import { useTranslate } from '@/i18n/use-translate'
import { matchesRepositoryIdentitySearch } from './identity/repository-identity-search'
import { ProjectConfigurationSections } from './project/ProjectConfigurationSections'
import { ProjectSettingsHub, type ProjectSettingsSubpage } from './project/ProjectSettingsHub'
import { ProjectSettingsSubpageView } from './project/ProjectSettingsSubpageView'
import { RepositoryIdentitySearchRows } from './RepositoryIdentitySearchRows'
import { useCopiedOrcaYamlTemplate } from './use-copied-orca-yaml-template'
import { RepositoryWorkspaceCleanupSection } from './workspace-cleanup/RepositoryWorkspaceCleanupSection'
import { getProjectRuntimeSessionSummary } from '@/lib/workspace/activity/repository-runtime-session-summary'
import { getRepoOwnerWorktreeVisibilityDefaults } from '../../../store/slices/worktrees/listing/worktree-visibility-defaults-by-host'
import {
  RepositoryFormatterSection,
  getRepositoryFormatterSearchEntry
} from './RepositoryFormatterSection'
import { isHomeProject } from '@/runtime/hosts/container/move-project-to-container'
import { useContainerHostsAvailable } from '@/runtime/hosts/container/use-container-hosts-available'
import { appStoreActions } from '@/store/actions'

const EMPTY_WSL_DISTROS: string[] = []
const EMPTY_REMOVAL_SETUPS: ProjectHostSetup[] = []

type RepositoryPaneProps = {
  repo: Repo
  yamlHooks: OrcaHooks | null
  hasHooksFile: boolean
  hooksInspectionReady: boolean
  hooksInspectionError?: boolean
  mayNeedUpdate: boolean
  updateRepo: (
    repoId: string,
    updates: RepositoryPaneRepoUpdate,
    options?: { hostId?: ExecutionHostId }
  ) => void | Promise<boolean>
  removeProject: () => void
  project?: Project | null
  /** Every checkout the remove action takes out of Orca. */
  removalSetups?: readonly ProjectHostSetup[]
  isLocalWindowsProject?: boolean
  wslAvailable?: boolean
  wslDistros?: string[]
  wslCapabilitiesLoading?: boolean
  updateProject?: (
    projectId: string,
    updates: ProjectUpdateArgs['updates']
  ) => void | Promise<unknown>
  /** Lets the repository's text pickers save model lists its host reports. */
  writeSourceControlAiSettings?: (patch: SourceControlAiSettingsPatch) => Promise<void>
  subPage?: ProjectSettingsSubpage | null
  onSubPageChange?: (page: ProjectSettingsSubpage | null) => void
}

export function RepositoryPane({
  repo,
  yamlHooks,
  hasHooksFile,
  hooksInspectionReady,
  hooksInspectionError = false,
  mayNeedUpdate,
  updateRepo,
  removeProject,
  project = null,
  removalSetups = EMPTY_REMOVAL_SETUPS,
  isLocalWindowsProject = false,
  wslAvailable = false,
  wslDistros = EMPTY_WSL_DISTROS,
  wslCapabilitiesLoading = false,
  updateProject,
  writeSourceControlAiSettings,
  subPage,
  onSubPageChange
}: RepositoryPaneProps): React.JSX.Element {
  const t = useTranslate()
  const isFolder = isFolderRepo(repo)
  const hooksSupported = useFolderSetupSupport(repo) === 'supported'
  // Bind writes to the switcher-selected owner; same-ID/self-paired repos must not use focused-host fallback.
  const selectedHostId = getRepoExecutionHostId(repo)
  const updateSelectedRepo = useCallback(
    (repoId: string, updates: RepositoryPaneRepoUpdate) =>
      updateRepo(repoId, updates, { hostId: selectedHostId }),
    [updateRepo, selectedHostId]
  )
  const containerHostsAvailable = useContainerHostsAvailable()
  const canRunInContainer =
    containerHostsAvailable &&
    project !== null &&
    !isHomeProject(repo) &&
    selectedHostId === LOCAL_EXECUTION_HOST_ID
  const searchQuery = useAppStoreKey('settingsSearchQuery')
  const settings = useAppStoreKey('settings')
  const worktreeVisibilityDefaultsByHost = useAppStoreKey('worktreeVisibilityDefaultsByHost')
  const repoOwnerSettings = settings
    ? {
        ...settings,
        worktreeVisibilityDefaults: getRepoOwnerWorktreeVisibilityDefaults(
          repo,
          settings,
          worktreeVisibilityDefaultsByHost
        )
      }
    : null
  const fetchWorktrees = appStoreActions.fetchWorktrees
  const runtimeSessionSummary = useAppStore(
    useShallow((state) => getProjectRuntimeSessionSummary(state, repo.id))
  )
  const {
    copiedTemplate,
    setRootRef: setRepositoryPaneRootRef,
    handleCopyTemplate
  } = useCopiedOrcaYamlTemplate()
  const [subpageState, setSubpageState] = useState<{
    repoId: string
    page: ProjectSettingsSubpage | null
  }>({ repoId: repo.id, page: null })
  const activeSubpage =
    onSubPageChange !== undefined
      ? (subPage ?? null)
      : subpageState.repoId === repo.id
        ? subpageState.page
        : null
  const setActiveSubpage = (page: ProjectSettingsSubpage | null): void => {
    if (onSubPageChange) {
      onSubPageChange(page)
    } else {
      setSubpageState({ repoId: repo.id, page })
    }
  }
  // Project-name search navigates to the project; it must not hide child controls that omit the name.
  const forceFullPaneForRepoMatch = matchesRepositoryIdentitySearch(searchQuery, repo)

  const updateSelectedRepoHookSettings: UpdateHookSettings = (_settings, change) =>
    updateSelectedRepo(repo.id, change)

  const refreshRepoWorktrees = useCallback(
    (repoId: string) =>
      fetchWorktrees(repoId, {
        executionHostId: selectedHostId,
        requireAuthoritative: true
      }),
    [fetchWorktrees, selectedHostId]
  )

  const {
    identity: identityEntries,
    sparsePresets: sparsePresetEntries,
    hooks: hooksEntries,
    mcp: mcpEntries,
    sharedPaths: symlinkEntries,
    sourceControlAi: sourceControlAiEntries,
    projectRuntime: projectRuntimeEntries,
    removeProject: removeProjectEntry,
    sidebarVisibility: sidebarVisibilityEntry
  } = getRepositoryPaneSearchMetadata(repo, { isLocalWindowsProject }, t)

  const hooksSection =
    hooksSupported &&
    (forceFullPaneForRepoMatch || matchesSettingsSearch(searchQuery, hooksEntries)) ? (
      <RepositoryHooksSection
        key="hooks"
        repo={repo}
        gitRepo={repo}
        yamlHooks={yamlHooks}
        hasHooksFile={hasHooksFile}
        hooksInspectionReady={hooksInspectionReady}
        hooksInspectionError={hooksInspectionError}
        mayNeedUpdate={mayNeedUpdate}
        copiedTemplate={copiedTemplate}
        forceVisible={forceFullPaneForRepoMatch}
        onCopyTemplate={() => void handleCopyTemplate()}
        onUpdateHookSettings={updateSelectedRepoHookSettings}
      />
    ) : null

  // Lead with identity, then frequently edited setup commands, before secondary repository controls.
  const visibleSections = [
    forceFullPaneForRepoMatch || matchesSettingsSearch(searchQuery, identityEntries) ? (
      <SettingsGroup
        key="identity"
        title={t('auto.components.settings.RepositoryPane.499a437335', 'Identity')}
        description={
          <>
            {t(
              'auto.components.settings.RepositoryPane.b0a0c14a1c',
              'Project-specific display details for the sidebar and tabs.'
            )}
            <span className="block">
              {t('auto.components.settings.RepositoryPane.323debba71', 'Type:')}{' '}
              <span className="text-foreground">{getRepoKindLabel(repo)}</span>
            </span>
            {isFolder ? (
              <span className="block">
                {t(
                  'auto.components.settings.RepositoryPane.ee5a290616',
                  'Opened as folder. Git features are unavailable for this workspace.'
                )}
              </span>
            ) : null}
          </>
        }
      >
        <RepositoryIdentitySearchRows
          repo={repo}
          project={project}
          selectedHostId={selectedHostId}
          searchQuery={searchQuery}
          forceVisible={forceFullPaneForRepoMatch}
          settings={settings}
          repoOwnerSettings={repoOwnerSettings}
          isLocalWindowsProject={isLocalWindowsProject}
          wslAvailable={wslAvailable}
          wslDistros={wslDistros}
          wslCapabilitiesLoading={wslCapabilitiesLoading}
          runtimeSessionSummary={runtimeSessionSummary}
          projectRuntimeEntries={projectRuntimeEntries}
          updateSelectedRepo={updateSelectedRepo}
          updateProject={updateProject}
          refreshRepoWorktrees={refreshRepoWorktrees}
        />
      </SettingsGroup>
    ) : null,
    <ProjectConfigurationSections
      key={`project-config:${selectedHostId}:${repo.id}`}
      repo={repo}
      project={project}
      yamlHooks={yamlHooks}
      updateProject={updateProject}
      forceVisible={forceFullPaneForRepoMatch}
    />,
    <RepositoryWorkspaceCleanupSection
      key={`workspace-cleanup:${selectedHostId}:${repo.id}`}
      repo={repo}
      updateRepo={updateSelectedRepo}
      forceVisible={forceFullPaneForRepoMatch}
    />,
    hooksSection,
    forceFullPaneForRepoMatch ||
    matchesSettingsSearch(searchQuery, [getRepositoryFormatterSearchEntry(t)]) ? (
      <RepositoryFormatterSection
        key={`formatter-${repo.id}-${selectedHostId}`}
        repo={repo}
        updateRepo={updateSelectedRepo}
        forceVisible={forceFullPaneForRepoMatch}
      />
    ) : null,
    !isFolder &&
    (forceFullPaneForRepoMatch || matchesSettingsSearch(searchQuery, sourceControlAiEntries)) ? (
      <RepositorySourceControlAiSection
        key="source-control-ai"
        repo={repo}
        updateRepo={updateSelectedRepo}
        writeSourceControlAiSettings={writeSourceControlAiSettings}
      />
    ) : null,
    !isFolder &&
    !repo.connectionId &&
    (forceFullPaneForRepoMatch || matchesSettingsSearch(searchQuery, symlinkEntries)) ? (
      <WorktreeSymlinksSection key="symlinks" repo={repo} updateRepo={updateSelectedRepo} />
    ) : null,
    !isFolder &&
    (forceFullPaneForRepoMatch || matchesSettingsSearch(searchQuery, sparsePresetEntries)) ? (
      <SparsePresetSettingsSection
        key={`sparse-presets:${getRepoHostIdentity(repo)}`}
        repo={repo}
      />
    ) : null,
    forceFullPaneForRepoMatch || matchesSettingsSearch(searchQuery, mcpEntries) ? (
      <RepositoryMcpSection key={`mcp-configs:${selectedHostId}:${repo.id}`} repo={repo} />
    ) : null,
    forceFullPaneForRepoMatch || matchesSettingsSearch(searchQuery, [sidebarVisibilityEntry]) ? (
      <RepositorySidebarVisibilitySection
        key="sidebar-visibility"
        repo={repo}
        searchEntry={sidebarVisibilityEntry}
        forceVisible={forceFullPaneForRepoMatch}
      />
    ) : null,
    // Last on the page: removal is rare and should not sit above everyday settings.
    forceFullPaneForRepoMatch || matchesSettingsSearch(searchQuery, [removeProjectEntry]) ? (
      <RepositoryRemoveProjectSection
        key="remove-project"
        repo={repo}
        setups={removalSetups}
        removalScope="project"
        searchEntry={removeProjectEntry}
        forceVisible={forceFullPaneForRepoMatch}
        removeProject={removeProject}
      />
    ) : null
  ].filter(Boolean)

  const removeSection = (
    <RepositoryRemoveProjectSection
      key="remove-project"
      repo={repo}
      setups={removalSetups}
      removalScope="project"
      searchEntry={removeProjectEntry}
      forceVisible={forceFullPaneForRepoMatch || searchQuery.trim().length === 0}
      removeProject={removeProject}
    />
  )

  if (searchQuery.trim().length === 0) {
    if (activeSubpage === null) {
      return (
        <div ref={setRepositoryPaneRootRef}>
          <ProjectSettingsHub
            repo={repo}
            project={project}
            yamlHooks={yamlHooks}
            hooksSupported={hooksSupported}
            showsHostsPage={isLocalWindowsProject || canRunInContainer}
            onOpenSubpage={setActiveSubpage}
            removeSection={removeSection}
          />
        </div>
      )
    }
    return (
      <div ref={setRepositoryPaneRootRef}>
        <ProjectSettingsSubpageView
          subpage={activeSubpage}
          repo={repo}
          project={project}
          yamlHooks={yamlHooks}
          selectedHostId={selectedHostId}
          settings={settings}
          repoOwnerSettings={repoOwnerSettings}
          isLocalWindowsProject={isLocalWindowsProject}
          canRunInContainer={canRunInContainer}
          wslAvailable={wslAvailable}
          wslDistros={wslDistros}
          wslCapabilitiesLoading={wslCapabilitiesLoading}
          runtimeSessionSummary={runtimeSessionSummary}
          projectRuntimeEntries={projectRuntimeEntries}
          sidebarVisibilityEntry={sidebarVisibilityEntry}
          hooksSection={hooksSection}
          updateSelectedRepo={updateSelectedRepo}
          updateProject={updateProject}
          writeSourceControlAiSettings={writeSourceControlAiSettings}
          refreshRepoWorktrees={refreshRepoWorktrees}
          onBack={onSubPageChange ? undefined : () => setActiveSubpage(null)}
        />
      </div>
    )
  }

  return (
    <div ref={setRepositoryPaneRootRef} className="space-y-10">
      {visibleSections}
    </div>
  )
}
