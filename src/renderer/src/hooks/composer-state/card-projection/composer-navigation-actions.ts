import type { ComposerGroups } from '../composer-groups'
import { useCallback } from 'react'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'
import { taskSourceRelayedWslHost } from '../../../../../shared/work-items/task-source-relayed-wsl-host'

function getSourceEnvironmentId(source: TaskSourceContext | null): string | null {
  const host = parseExecutionHostId(source?.hostId)
  return host?.kind === 'runtime' ? host.environmentId : null
}

export function useComposerNavigationActions(
  groups: Pick<
    ComposerGroups,
    | 'composerTargetStore'
    | 'initialTargetState'
    | 'runtimeTargetSelection'
    | 'sourceContextState'
    | 'workspaceIdentityState'
    | 'asyncComposerState'
  >
) {
  const {
    closeModal,
    openSettingsPage,
    openSettingsTarget,
    setActiveRuntimeEnvironmentPreference
  } = groups.composerTargetStore
  const { selectedProjectGroup } = groups.initialTargetState
  const { folderPathStatusBlocksCreate, folderTargetRequiresConnection } =
    groups.runtimeTargetSelection
  const { smartNameJiraSourceContext } = groups.sourceContextState
  const { sourceIntentBlocksCreate } = groups.workspaceIdentityState
  const { creating } = groups.asyncComposerState

  const handleOpenAgentSettings = useCallback((): void => {
    openSettingsTarget({ pane: 'agents', repoId: null })
    openSettingsPage()
    closeModal()
  }, [closeModal, openSettingsPage, openSettingsTarget])

  const handleOpenJiraSettings = useCallback((): void => {
    const sourceEnvironmentId = getSourceEnvironmentId(smartNameJiraSourceContext)
    void setActiveRuntimeEnvironmentPreference(sourceEnvironmentId).then((selected) => {
      if (!selected) {
        return
      }
      openSettingsTarget({ pane: 'integrations', repoId: null })
      openSettingsPage()
      closeModal()
    })
  }, [
    closeModal,
    openSettingsPage,
    openSettingsTarget,
    setActiveRuntimeEnvironmentPreference,
    smartNameJiraSourceContext
  ])

  const folderCreateDisabled =
    creating ||
    sourceIntentBlocksCreate ||
    !selectedProjectGroup?.parentPath ||
    folderPathStatusBlocksCreate ||
    folderTargetRequiresConnection

  // Why: a relayed WSL host's Jira connection lives on that host, which Settings here cannot show,
  // and switching servers to it fails. No link; the status says where to connect instead.
  const jiraSourceIsRelayedWslHost = taskSourceRelayedWslHost(smartNameJiraSourceContext) !== null

  return {
    handleOpenAgentSettings,
    handleOpenJiraSettings: jiraSourceIsRelayedWslHost ? undefined : handleOpenJiraSettings,
    folderCreateDisabled
  }
}
