import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import type { RepoCommandKind } from '#shared/workspace-setup/repo-command-kind'
import type {
  OrcaHooks,
  SetupAgentStartupPolicy,
  SetupRunPolicy
} from '../../../../../../shared/workspace-setup/orca-yaml-hook-types'
import {
  isProjectGroupHookTrustKey,
  type WorkspaceHookOwner
} from '../../../../../../shared/workspace-setup/hooks/workspace-hook-owner'
import { isOrcaHookRepoIdOnSeveralHosts } from '../../../../../../shared/workspace-setup/hooks/orca-hook-trust-entries'
import { reposForPairedHookTrustHost } from '@/runtime/repo-hooks/remote-orca-hook-trust'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../../../../shared/repository/repo-kind'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { getRepositoryLocalCommandsSectionId } from '../repository-settings-targets'
import { getLocalHookFields, type HookYamlPresentation } from './repository-hook-settings-draft'
import { repositoryHookPolicyView, repositoryYamlHooksState } from './repository-hooks-section-view'
import {
  LocalCommandSourceNotice,
  RepositoryHookScriptSetting
} from './RepositoryHookScriptSetting'
import {
  RepositoryHookCommandSourceSetting,
  RepositorySetupAgentStartupSetting,
  RepositorySetupRunPolicySetting
} from './RepositoryHookPolicySettings'
import { RepositorySetupScriptExample } from './RepositorySetupScriptExample'
import { OrcaYamlApprovalRow } from './OrcaYamlApprovalRow'
import { RepositoryIssueCommandSetting } from './RepositoryIssueCommandSetting'
import {
  useRepositoryHookSettingsDraft,
  type UpdateHookSettings
} from './use-repository-hook-settings-draft'
import { copyUnsavedHookScripts, markHookScriptsSaved } from './copy-unsaved-hook-script'
import { useRepositoryIssueCommand } from './use-repository-issue-command'
import {
  getRepositoryGitHooksSearchParts,
  getRepositoryHookScriptDescription
} from './repository-git-hooks-search-entries'

type RepositoryHooksSectionProps = {
  repo: WorkspaceHookOwner
  gitRepo?: Repo
  showArchive?: boolean
  yamlPresentation?: HookYamlPresentation
  setupExample?: string
  yamlHooks: OrcaHooks | null
  hasHooksFile: boolean
  hooksInspectionReady: boolean
  hooksInspectionError?: boolean
  mayNeedUpdate: boolean
  copiedTemplate: boolean
  forceVisible?: boolean
  onCopyTemplate: () => void
  onUpdateHookSettings: UpdateHookSettings
}

export function RepositoryHooksSection({
  repo,
  gitRepo,
  setupExample,
  showArchive = true,
  yamlPresentation,
  yamlHooks,
  hasHooksFile,
  hooksInspectionReady,
  hooksInspectionError = false,
  mayNeedUpdate,
  copiedTemplate,
  forceVisible = false,
  onCopyTemplate,
  onUpdateHookSettings
}: RepositoryHooksSectionProps): React.JSX.Element {
  const t = useTranslate()
  const settingsSearchQuery = useAppStoreKey('settingsSearchQuery')
  const repos = useAppStoreKey('repos')
  const selectedHostId = getRepoExecutionHostId(repo)
  const isRepoIdOnSeveralHosts = useMemo(
    () =>
      isOrcaHookRepoIdOnSeveralHosts(reposForPairedHookTrustHost(repos, selectedHostId), repo.id),
    [repos, repo.id, selectedHostId]
  )
  const repoHostIdentity = `${selectedHostId}\0${repo.id}`
  const yamlState = repositoryYamlHooksState({
    yamlHooks,
    hasHooksFile,
    hooksInspectionReady,
    hooksInspectionError,
    mayNeedUpdate
  })
  const {
    hookSettingsDraft,
    scriptSaveStatus,
    updateScriptDraft,
    commitScriptDraft,
    flushScriptDraftOnUnmount,
    updateHookSettingsPolicyDraft
  } = useRepositoryHookSettingsDraft({
    repo,
    repoHostIdentity,
    onUpdateHookSettings,
    // A project group reports its own failures.
    onSaveFailed: gitRepo
      ? (unsaved) => {
          for (const options of copyUnsavedHookScripts(repoHostIdentity, unsaved)) {
            toast.error(
              t(
                'components.settings.repositoryHooks.saveFailed',
                'The hook settings for {{name}} may not have been saved. Check them and try again.',
                { name: gitRepo.displayName }
              ),
              options
            )
          }
        }
      : undefined,
    onSaved: (saved) => markHookScriptsSaved(repoHostIdentity, repo.displayName, saved)
  })
  const isFolder = isFolderRepo(repo)
  const hookSearch = getRepositoryGitHooksSearchParts(repo, t)
  const localHookFields = getLocalHookFields(t, isFolder)
  const selectedSetupRunPolicy: SetupRunPolicy =
    hookSettingsDraft.setupRunPolicy ?? 'run-by-default'
  const selectedSetupAgentStartupPolicy: SetupAgentStartupPolicy =
    hookSettingsDraft.setupAgentStartupPolicy ?? 'start-immediately'
  const hookPolicy = repositoryHookPolicyView({
    hookSettingsDraft,
    yamlHooks,
    hooksInspectionReady,
    showArchive,
    t
  })
  const isProjectGroupOwner = isProjectGroupHookTrustKey(repo.id)
  const showOrcaYamlApproval = !isRepoIdOnSeveralHosts
  const [isAdvancedOpen, setIsAdvancedOpen] = useState(false)

  return (
    <div ref={flushScriptDraftOnUnmount}>
      <SettingsGroup
        title={
          isFolder
            ? t('components.settings.RepositoryHooksSection.folderTitle', 'Workspace hooks')
            : t('auto.components.settings.RepositoryHooksSection.01bdba296f', 'Worktree hooks')
        }
        description={
          !showArchive
            ? t(
                'settings.groupHooks.description',
                'Run in the shared folder when creating a workspace. Local scripts stay here. Your team shares `orca.yaml`.'
              )
            : isFolder
              ? t(
                  'components.settings.RepositoryHooksSection.folderDescription',
                  'Run in the shared folder when creating or removing a workspace. Local scripts stay here. Your team shares `orca.yaml`.'
                )
              : t(
                  'auto.components.settings.RepositoryHooksSection.8567127a40',
                  'Run when creating or archiving worktrees. Local scripts stay on this computer. Your team shares `orca.yaml`.'
                )
        }
      >
        {showOrcaYamlApproval ? (
          <OrcaYamlApprovalRow
            repoId={repo.id}
            hostId={selectedHostId}
            hasSharedScript={hookPolicy.hasSharedScript && !isProjectGroupOwner}
            hasSharedSetup={hookPolicy.hasSharedSetupTrust}
            forceVisible={forceVisible}
          />
        ) : null}
        <SearchableSetting
          title={t('auto.components.settings.RepositoryHooksSection.1ecf0b115a', 'Setup script')}
          description={getRepositoryHookScriptDescription(repo, 'setup', t)}
          className="py-4"
          forceVisible={forceVisible}
          keywords={hookSearch.setup.keywords}
        >
          <RepositoryHookScriptSetting
            key={`${repoHostIdentity}:setup`}
            field={localHookFields[0]}
            value={hookSettingsDraft.scripts.setup ?? ''}
            hasShared={hookPolicy.hasSharedSetupScript}
            sharedScript={yamlHooks?.scripts.setup}
            saveStatus={scriptSaveStatus.setup}
            onChange={(next) => updateScriptDraft('setup', next)}
            onCommit={commitScriptDraft}
            sectionId={getRepositoryLocalCommandsSectionId(repo.id)}
          />
          {setupExample ? (
            <RepositorySetupScriptExample
              script={setupExample}
              onUse={() => {
                updateScriptDraft('setup', setupExample)
                commitScriptDraft()
              }}
            />
          ) : null}
        </SearchableSetting>
        <SearchableSetting
          title={t(
            'auto.components.settings.RepositoryHooksSection.1c17e751c4',
            'When to run setup'
          )}
          description={t(
            'auto.components.settings.RepositoryHooksSection.63e1783173',
            'Choose the default behavior when a setup script is available.'
          )}
          className="py-4"
          forceVisible={forceVisible}
          keywords={hookSearch.whenToRunSetup.keywords}
        >
          <RepositorySetupRunPolicySetting
            isFolder={isFolder}
            setupRunPolicy={selectedSetupRunPolicy}
            onRunPolicyChange={(setupRunPolicy) =>
              updateHookSettingsPolicyDraft({ setupRunPolicy })
            }
          />
        </SearchableSetting>
        <SearchableSetting
          title={t(
            'auto.components.settings.RepositoryHooksSection.waitForSetupBeforeAgent',
            'Wait for setup to complete before starting agent'
          )}
          className="py-4"
          forceVisible={forceVisible}
          keywords={hookSearch.whenToRunSetup.keywords}
        >
          <RepositorySetupAgentStartupSetting
            setupAgentStartupPolicy={selectedSetupAgentStartupPolicy}
            onStartupPolicyChange={(setupAgentStartupPolicy) =>
              updateHookSettingsPolicyDraft({ setupAgentStartupPolicy })
            }
          />
        </SearchableSetting>
        {showArchive ? (
          <SearchableSetting
            title={t(
              'auto.components.settings.RepositoryHooksSection.bfdb1266ce',
              'Archive script'
            )}
            description={getRepositoryHookScriptDescription(repo, 'archive', t)}
            className="py-4"
            forceVisible={forceVisible}
            keywords={hookSearch.archive.keywords}
          >
            <RepositoryHookScriptSetting
              key={`${repoHostIdentity}:archive`}
              field={localHookFields[1]}
              value={hookSettingsDraft.scripts.archive ?? ''}
              hasShared={hookPolicy.hasSharedArchiveScript}
              sharedScript={yamlHooks?.scripts.archive}
              saveStatus={scriptSaveStatus.archive}
              onChange={(next) => updateScriptDraft('archive', next)}
              onCommit={commitScriptDraft}
            />
          </SearchableSetting>
        ) : null}
        {hookPolicy.localCommandSourceNotice ? (
          <div data-settings-row="" className="py-4">
            <LocalCommandSourceNotice
              notice={hookPolicy.localCommandSourceNotice}
              onSelectPolicy={(commandSourcePolicy) =>
                updateHookSettingsPolicyDraft({ commandSourcePolicy })
              }
            />
          </div>
        ) : null}
        {gitRepo && !isFolder ? (
          <>
            <RepositoryIssueCommandRow
              kind="issue"
              repo={gitRepo}
              repoHostIdentity={repoHostIdentity}
              forceVisible={forceVisible}
            />
            <RepositoryIssueCommandRow
              kind="review"
              repo={gitRepo}
              repoHostIdentity={repoHostIdentity}
              forceVisible={forceVisible}
            />
          </>
        ) : null}
        <SearchableSetting
          title={t('auto.components.settings.RepositoryHooksSection.c9bc1bfd8f', 'Advanced')}
          description={t(
            'auto.components.settings.RepositoryHooksSection.610d90fdbd',
            'Command source and orca.yaml details.'
          )}
          className="py-4"
          forceVisible={forceVisible}
          keywords={hookSearch.advanced.keywords}
        >
          <RepositoryHookCommandSourceSetting
            setupOnly={!showArchive}
            yamlPresentation={yamlPresentation}
            searchQuery={settingsSearchQuery}
            selectedPolicy={hookPolicy.commandSourcePolicy}
            yamlState={yamlState}
            yamlHooks={yamlHooks}
            copiedTemplate={copiedTemplate}
            onSelectPolicy={(commandSourcePolicy) =>
              updateHookSettingsPolicyDraft({ commandSourcePolicy })
            }
            onCopyTemplate={onCopyTemplate}
            isAdvancedOpen={isAdvancedOpen}
            onAdvancedOpenChange={setIsAdvancedOpen}
          />
        </SearchableSetting>
      </SettingsGroup>
    </div>
  )
}

/** Issue and review commands need a Git repo, so only Git projects mount its file inspection. */
function RepositoryIssueCommandRow({
  kind,
  repo,
  repoHostIdentity,
  forceVisible
}: {
  kind: RepoCommandKind
  repo: Repo
  repoHostIdentity: string
  forceVisible: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const { githubIssueCommand, reviewCommand } = getRepositoryGitHooksSearchParts(repo, t)
  const issueCommand = useRepositoryIssueCommand({
    repoId: repo.id,
    repoHostIdentity,
    selectedHostId: getRepoExecutionHostId(repo),
    kind
  })
  return (
    <SearchableSetting
      title={
        kind === 'review'
          ? t(
              'auto.components.settings.RepositoryHooksSection.reviewCommandTitle',
              'Custom review command'
            )
          : t(
              'auto.components.settings.RepositoryHooksSection.da00f141c2',
              'Custom GitHub issue command'
            )
      }
      description={
        kind === 'review'
          ? t(
              'auto.components.settings.RepositoryHooksSection.reviewCommandOverrideDescription',
              'Optional per-user override for the linked pull or merge request prompt.'
            )
          : t(
              'auto.components.settings.RepositoryHooksSection.2cc27dc12b',
              'Optional per-user override for the linked-issue command.'
            )
      }
      className="py-4"
      forceVisible={forceVisible}
      keywords={(kind === 'review' ? reviewCommand : githubIssueCommand).keywords}
    >
      <RepositoryIssueCommandSetting kind={kind} {...issueCommand} />
    </SearchableSetting>
  )
}
