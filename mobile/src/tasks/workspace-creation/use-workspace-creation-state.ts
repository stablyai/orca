import { useCallback, useState } from 'react'
import { useBottomDrawerFollowUp } from '../../components/bottom-drawer/use-bottom-drawer-follow-up'
import type { WorkspaceAgentChoice } from '../../new-workspace/creation/workspace-agent-selection'
import type { WorkspaceSshRecord } from '../../new-workspace/creation/workspace-ssh-gate'
import type { BaseRefSearchResult } from '../../../../src/shared/repository/repo-types'
import type { SparsePreset } from '../../../../src/shared/worktree/create-types'
import type {
  OrcaYamlTrustPrompt,
  SetupPrompt,
  TaskItem,
  WorkspaceCreateDraft,
  WorkspaceSparseDraft
} from '../mobile-tasks-project-workspace-types'

/** Everything the create workspace sheets hold: the item, the form, its pickers and its prompts. */
export function useWorkspaceCreationState() {
  // Jira/Linear issues have no repo; ask for a target instead of choosing the first.
  const [workspaceRepoPickerItem, setWorkspaceRepoPickerItem] = useState<Extract<
    TaskItem,
    { provider: 'linear' | 'jira' }
  > | null>(null)
  const [workspaceCreateDraft, setWorkspaceCreateDraft] = useState<WorkspaceCreateDraft | null>(
    null
  )
  const [workspaceNameDraft, setWorkspaceNameDraft] = useState('')
  const [workspaceLastAutoName, setWorkspaceLastAutoName] = useState('')
  const [workspaceBranchAutoName, setWorkspaceBranchAutoName] = useState('')
  const [workspaceBranchNameOverride, setWorkspaceBranchNameOverride] = useState<
    string | undefined
  >(undefined)
  const [workspaceBaseBranch, setWorkspaceBaseBranch] = useState<BaseRefSearchResult | null>(null)
  const [workspaceBaseBranchQuery, setWorkspaceBaseBranchQuery] = useState('')
  const [workspaceBaseBranchResults, setWorkspaceBaseBranchResults] = useState<
    BaseRefSearchResult[]
  >([])
  const [workspaceBaseBranchLoading, setWorkspaceBaseBranchLoading] = useState(false)
  const [workspaceBaseBranchError, setWorkspaceBaseBranchError] = useState('')
  const [workspaceSparsePresets, setWorkspaceSparsePresets] = useState<SparsePreset[]>([])
  const [workspaceSparsePresetsLoading, setWorkspaceSparsePresetsLoading] = useState(false)
  const [workspaceSparsePresetsLoaded, setWorkspaceSparsePresetsLoaded] = useState(false)
  const [_workspaceSparsePresetsError, setWorkspaceSparsePresetsError] = useState('')
  const [workspaceSparseReloadKey, setWorkspaceSparseReloadKey] = useState(0)
  const [workspaceSparsePresetId, setWorkspaceSparsePresetId] = useState<string | null>(null)
  const [workspaceSparseDraft, setWorkspaceSparseDraft] = useState<WorkspaceSparseDraft | null>(
    null
  )
  const [workspaceSparseSaving, setWorkspaceSparseSaving] = useState(false)
  const [workspaceAgent, setWorkspaceAgent] = useState<WorkspaceAgentChoice | null>(null)
  const [workspaceAgentOverridden, setWorkspaceAgentOverridden] = useState(false)
  const [workspaceDetectedAgentIds, setWorkspaceDetectedAgentIds] = useState<Set<string> | null>(
    null
  )
  const [workspaceSshState, setWorkspaceSshState] = useState<WorkspaceSshRecord | null>(null)
  const [workspaceSshConnecting, setWorkspaceSshConnecting] = useState(false)
  const [showWorkspaceAgentPicker, setShowWorkspaceAgentPicker] = useState(false)
  const [showWorkspaceCreateRepoPicker, setShowWorkspaceCreateRepoPicker] = useState(false)
  const [showWorkspaceAdvanced, setShowWorkspaceAdvanced] = useState(false)
  const [showWorkspaceBaseBranchPicker, setShowWorkspaceBaseBranchPicker] = useState(false)
  const [showWorkspaceSparsePicker, setShowWorkspaceSparsePicker] = useState(false)
  const [setupPrompt, setSetupPrompt] = useState<SetupPrompt | null>(null)
  const [creatingKey, setCreatingKey] = useState<string | null>(null)
  const [orcaYamlTrustPrompt, setOrcaYamlTrustPrompt] = useState<OrcaYamlTrustPrompt | null>(null)
  const repoPickerHandoff = useBottomDrawerFollowUp(() => setWorkspaceRepoPickerItem(null))

  const resetWorkspaceCreateState = useCallback((): void => {
    setWorkspaceRepoPickerItem(null)
    setWorkspaceCreateDraft(null)
    setWorkspaceNameDraft('')
    setWorkspaceLastAutoName('')
    setWorkspaceBranchAutoName('')
    setWorkspaceBranchNameOverride(undefined)
    setWorkspaceBaseBranch(null)
    setWorkspaceBaseBranchQuery('')
    setWorkspaceBaseBranchResults([])
    setWorkspaceBaseBranchLoading(false)
    setWorkspaceBaseBranchError('')
    setWorkspaceSparsePresets([])
    setWorkspaceSparsePresetsLoading(false)
    setWorkspaceSparsePresetsLoaded(false)
    setWorkspaceSparsePresetsError('')
    setWorkspaceSparseReloadKey(0)
    setWorkspaceSparsePresetId(null)
    setWorkspaceSparseDraft(null)
    setWorkspaceSparseSaving(false)
    setWorkspaceAgent(null)
    setWorkspaceAgentOverridden(false)
    setWorkspaceDetectedAgentIds(null)
    setWorkspaceSshState(null)
    setWorkspaceSshConnecting(false)
    setShowWorkspaceAgentPicker(false)
    setShowWorkspaceCreateRepoPicker(false)
    setShowWorkspaceAdvanced(false)
    setShowWorkspaceBaseBranchPicker(false)
    setShowWorkspaceSparsePicker(false)
    setSetupPrompt(null)
    setOrcaYamlTrustPrompt(null)
  }, [])
  return {
    repoPickerHandoff,
    workspaceRepoPickerItem,
    setWorkspaceRepoPickerItem,
    workspaceCreateDraft,
    setWorkspaceCreateDraft,
    workspaceNameDraft,
    setWorkspaceNameDraft,
    workspaceLastAutoName,
    setWorkspaceLastAutoName,
    workspaceBranchAutoName,
    setWorkspaceBranchAutoName,
    workspaceBranchNameOverride,
    setWorkspaceBranchNameOverride,
    workspaceBaseBranch,
    setWorkspaceBaseBranch,
    workspaceBaseBranchQuery,
    setWorkspaceBaseBranchQuery,
    workspaceBaseBranchResults,
    setWorkspaceBaseBranchResults,
    workspaceBaseBranchLoading,
    setWorkspaceBaseBranchLoading,
    workspaceBaseBranchError,
    setWorkspaceBaseBranchError,
    workspaceSparsePresets,
    setWorkspaceSparsePresets,
    workspaceSparsePresetsLoading,
    setWorkspaceSparsePresetsLoading,
    workspaceSparsePresetsLoaded,
    setWorkspaceSparsePresetsLoaded,
    _workspaceSparsePresetsError,
    setWorkspaceSparsePresetsError,
    workspaceSparseReloadKey,
    setWorkspaceSparseReloadKey,
    workspaceSparsePresetId,
    setWorkspaceSparsePresetId,
    workspaceSparseDraft,
    setWorkspaceSparseDraft,
    workspaceSparseSaving,
    setWorkspaceSparseSaving,
    workspaceAgent,
    setWorkspaceAgent,
    workspaceAgentOverridden,
    setWorkspaceAgentOverridden,
    workspaceDetectedAgentIds,
    setWorkspaceDetectedAgentIds,
    workspaceSshState,
    setWorkspaceSshState,
    workspaceSshConnecting,
    setWorkspaceSshConnecting,
    showWorkspaceAgentPicker,
    setShowWorkspaceAgentPicker,
    showWorkspaceCreateRepoPicker,
    setShowWorkspaceCreateRepoPicker,
    showWorkspaceAdvanced,
    setShowWorkspaceAdvanced,
    showWorkspaceBaseBranchPicker,
    setShowWorkspaceBaseBranchPicker,
    showWorkspaceSparsePicker,
    setShowWorkspaceSparsePicker,
    setupPrompt,
    setSetupPrompt,
    // A created workspace's review, including its approved run, keeps its item busy until it settles.
    creatingKey:
      creatingKey ?? (orcaYamlTrustPrompt?.created ? orcaYamlTrustPrompt.request.item.key : null),
    setCreatingKey,
    orcaYamlTrustPrompt,
    setOrcaYamlTrustPrompt,
    resetWorkspaceCreateState
  }
}

export type WorkspaceCreationState = ReturnType<typeof useWorkspaceCreationState>
