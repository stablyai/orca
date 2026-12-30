import { useCallback, useState } from 'react'
import type { WorkspaceAgentChoice } from '../../new-workspace/creation/workspace-agent-selection'
import type { BaseRefSearchResult } from '../../../../src/shared/repository/repo-types'
import type { SparsePreset } from '../../../../src/shared/worktree/create-types'
import type {
  WorkspaceCreateDraft,
  WorkspaceSparseDraft
} from '../mobile-tasks-project-workspace-types'

export type WorkspaceForm = {
  /** What the workspace is for. The form is open while this is set. */
  target: WorkspaceCreateDraft | null
  name: string
  /** The name last filled in for the user; while it equals `name`, a picked branch may replace it. */
  lastAutoName: string
  baseBranch: BaseRefSearchResult | null
  /** The name a picked branch filled in; the branch keeps its own name only while `name` equals it. */
  branchAutoName: string
  branchNameOverride: string | undefined
  baseBranchQuery: string
  baseBranchResults: BaseRefSearchResult[]
  baseBranchLoading: boolean
  baseBranchError: string
  agent: WorkspaceAgentChoice | null
  agentOverridden: boolean
  sparsePresets: SparsePreset[]
  sparsePresetsLoading: boolean
  sparsePresetsLoaded: boolean
  sparsePresetsError: string
  sparsePresetId: string | null
  sparseDraft: WorkspaceSparseDraft | null
  sparseSaving: boolean
  showRepoPicker: boolean
  showAgentPicker: boolean
  showAdvanced: boolean
  showBaseBranchPicker: boolean
  showSparsePicker: boolean
}

/** Where every opened form starts from. */
export const CLOSED_WORKSPACE_FORM: WorkspaceForm = {
  target: null,
  name: '',
  lastAutoName: '',
  baseBranch: null,
  branchAutoName: '',
  branchNameOverride: undefined,
  baseBranchQuery: '',
  baseBranchResults: [],
  baseBranchLoading: false,
  baseBranchError: '',
  agent: null,
  agentOverridden: false,
  sparsePresets: [],
  sparsePresetsLoading: false,
  sparsePresetsLoaded: false,
  sparsePresetsError: '',
  sparsePresetId: null,
  sparseDraft: null,
  sparseSaving: false,
  showRepoPicker: false,
  showAgentPicker: false,
  showAdvanced: false,
  showBaseBranchPicker: false,
  showSparsePicker: false
}

type WorkspaceFormChange =
  | Partial<WorkspaceForm>
  | ((current: WorkspaceForm) => Partial<WorkspaceForm>)

function changedForm(current: WorkspaceForm, change: WorkspaceFormChange): WorkspaceForm {
  const fields = typeof change === 'function' ? change(current) : change
  const next = { ...current, ...fields }
  // The same form back means no render, as with a state of its own for each field.
  return Object.entries(current).every(([field, value]) =>
    Object.is(value, Reflect.get(next, field))
  )
    ? current
    : next
}

export function useWorkspaceForm() {
  const [form, setForm] = useState(CLOSED_WORKSPACE_FORM)
  const updateForm = useCallback(
    (change: WorkspaceFormChange): void => setForm((current) => changedForm(current, change)),
    []
  )
  return { form, updateForm }
}
