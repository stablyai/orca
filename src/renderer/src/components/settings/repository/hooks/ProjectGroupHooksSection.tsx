import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import { projectGroupHookOwner } from '#shared/workspace-setup/hooks/workspace-hook-owner'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import {
  PROJECT_GROUP_FOLDER_SETUP_RUNTIME_CAPABILITY,
  PROJECT_GROUP_FOLDER_ARCHIVE_RUNTIME_CAPABILITY
} from '#shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { getFolderSourceRepos } from '#shared/folder-workspaces/folder-workspace-source-repos'
import { projectGroupSetupExample } from '#shared/project/groups/project-group-setup-example'
import { useClipboardTextCopyFeedback } from '@/hooks/clipboard/use-clipboard-text-copy-feedback'
import { useFolderSetupSupport } from '@/lib/workspace/creation/setup/folder-setup-support'
import { shallow } from '@/store/shallow'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { getFolderWorkspaceAgentLaunchFact } from '@/lib/workspace/creation/folder/folder-workspace-agent-startup'
import { MultiRepoUpgradeBanner } from './MultiRepoUpgradeBanner'
import { RepositoryHooksSection } from './RepositoryHooksSection'
import { useGroupHookSettings } from './use-group-hook-settings'
import { groupHookYamlPresentation } from './repository-hook-settings-draft'
import type {
  ProjectGroupHookSupport,
  ProjectGroupSettingsEntry
} from '@/components/settings/repository/hooks/use-supported-group-hook-settings'

export function ProjectGroupHooksSection({
  group
}: {
  group: ProjectGroupSettingsEntry
}): React.JSX.Element | null {
  return group.hookSupport ? (
    <GroupHooksEditor group={group} support={group.hookSupport} />
  ) : (
    <ObservedGroupHooksSection group={group} />
  )
}

function ObservedGroupHooksSection({ group }: { group: ProjectGroup }): React.JSX.Element | null {
  const owner = projectGroupHookOwner(group)
  const setup = useFolderSetupSupport(owner, PROJECT_GROUP_FOLDER_SETUP_RUNTIME_CAPABILITY)
  const archive = useFolderSetupSupport(owner, PROJECT_GROUP_FOLDER_ARCHIVE_RUNTIME_CAPABILITY)
  return (
    <GroupHooksEditor
      group={group}
      support={{
        setup: setup === 'supported',
        archive: archive === 'supported',
        pending: setup === 'pending' || archive === 'pending'
      }}
    />
  )
}

function GroupHooksEditor({
  group,
  support
}: {
  group: ProjectGroup
  support: ProjectGroupHookSupport
}): React.JSX.Element | null {
  const hostId = getRepoExecutionHostId(group)
  const { hookSettings, inspection, saving, updateHookSettings } = useGroupHookSettings(
    group,
    hostId,
    support
  )
  const yamlPresentation = groupHookYamlPresentation(support.archive)
  const { copyText, status } = useClipboardTextCopyFeedback(yamlPresentation.template)
  const owner = projectGroupHookOwner({ ...group, hookSettings })
  const [repos, groups, platform] = useAppStoreWithHostStatuses((state, statuses) => {
    const facts = getFolderWorkspaceAgentLaunchFact(state, statuses, group)
    return [
      state.repos,
      state.projectGroups,
      facts.kind === 'known' ? facts.platform : null
    ] as const
  }, shallow)
  if (!owner || !support.setup) {
    return null
  }
  const example = platform
    ? projectGroupSetupExample(getFolderSourceRepos(repos, groups, group), platform)
    : undefined
  const inspectionReady =
    inspection !== null && !inspection.unavailable && inspection.status !== 'error'
  const canUpgradeToMultiRepoProject =
    group.createdFrom === 'folder-scan' &&
    Boolean(group.parentPath) &&
    !group.parentGroupId &&
    !group.connectionId &&
    hostId === LOCAL_EXECUTION_HOST_ID

  return (
    <div className="min-w-0 space-y-5">
      {canUpgradeToMultiRepoProject ? <MultiRepoUpgradeBanner group={group} /> : null}
      <fieldset disabled={support.pending || !inspectionReady || saving} className="min-w-0">
        <RepositoryHooksSection
          repo={owner}
          showArchive={yamlPresentation.archive}
          yamlPresentation={yamlPresentation}
          yamlHooks={inspection?.hooks ?? null}
          hasHooksFile={inspection?.hasHooks ?? false}
          hooksInspectionReady={inspectionReady}
          mayNeedUpdate={inspection?.mayNeedUpdate ?? false}
          copiedTemplate={status === 'copied'}
          onCopyTemplate={() => void copyText()}
          setupExample={example}
          onUpdateHookSettings={updateHookSettings}
        />
      </fieldset>
    </div>
  )
}
