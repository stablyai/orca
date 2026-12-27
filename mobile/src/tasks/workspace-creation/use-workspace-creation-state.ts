import { useCallback, useState } from 'react'
import { useBottomDrawerFollowUp } from '../../components/bottom-drawer/use-bottom-drawer-follow-up'
import type { WorkspaceSshRecord } from '../../new-workspace/creation/workspace-ssh-gate'
import type {
  OrcaYamlTrustPrompt,
  SetupPrompt,
  TaskItem
} from '../mobile-tasks-project-workspace-types'
import { CLOSED_WORKSPACE_FORM, useWorkspaceForm } from './workspace-form'

/** Everything the create workspace sheets hold: the form, what its host answered, and its prompts. */
export function useWorkspaceCreationState() {
  // Jira/Linear issues have no repo; ask for a target instead of choosing the first.
  const [workspaceRepoPickerItem, setWorkspaceRepoPickerItem] = useState<Extract<
    TaskItem,
    { provider: 'linear' | 'jira' }
  > | null>(null)
  const { form, updateForm } = useWorkspaceForm()
  const [workspaceDetectedAgentIds, setWorkspaceDetectedAgentIds] = useState<Set<string> | null>(
    null
  )
  const [workspaceSshState, setWorkspaceSshState] = useState<WorkspaceSshRecord | null>(null)
  const [workspaceSshConnecting, setWorkspaceSshConnecting] = useState(false)
  const [setupPrompt, setSetupPrompt] = useState<SetupPrompt | null>(null)
  const [creatingKey, setCreatingKey] = useState<string | null>(null)
  const [orcaYamlTrustPrompt, setOrcaYamlTrustPrompt] = useState<OrcaYamlTrustPrompt | null>(null)
  const repoPickerHandoff = useBottomDrawerFollowUp(() => setWorkspaceRepoPickerItem(null))

  // A lost connection keeps the form for the reconnect; only the trust prompt must be asked again.
  const closeWorkspaceCreation = useCallback(
    ({ keepForm }: { keepForm: boolean }): void => {
      setOrcaYamlTrustPrompt(null)
      if (keepForm) {
        return
      }
      setWorkspaceRepoPickerItem(null)
      updateForm(CLOSED_WORKSPACE_FORM)
      setWorkspaceDetectedAgentIds(null)
      setWorkspaceSshState(null)
      setWorkspaceSshConnecting(false)
      setSetupPrompt(null)
    },
    [updateForm]
  )
  return {
    repoPickerHandoff,
    workspaceRepoPickerItem,
    setWorkspaceRepoPickerItem,
    form,
    updateForm,
    workspaceDetectedAgentIds,
    setWorkspaceDetectedAgentIds,
    workspaceSshState,
    setWorkspaceSshState,
    workspaceSshConnecting,
    setWorkspaceSshConnecting,
    setupPrompt,
    setSetupPrompt,
    // A created workspace's review, including its approved run, keeps its item busy until it settles.
    creatingKey:
      creatingKey ?? (orcaYamlTrustPrompt?.created ? orcaYamlTrustPrompt.request.item.key : null),
    setCreatingKey,
    orcaYamlTrustPrompt,
    setOrcaYamlTrustPrompt,
    closeWorkspaceCreation
  }
}

export type WorkspaceCreationState = ReturnType<typeof useWorkspaceCreationState>
