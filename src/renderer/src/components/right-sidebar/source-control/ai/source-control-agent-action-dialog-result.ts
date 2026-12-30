import type {
  AgentPickerDraft,
  AgentPickerEntry
} from '../../../../../../shared/agent-launch/picker/agent-launch-picker'
import type {
  CurrentActionSelection,
  SelectedSourceControlActionRecipe
} from '../../../../../../shared/source-control/ai/recipes/source-control-action-selection'
import type { getAgentCatalog } from '@/lib/agent-catalog/agent-catalog'
import type { useAppStore } from '@/store/index'
import type { useRepoById } from '@/store/repos/use-repository-catalog'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentLaunchSurface } from '@/lib/agent-session/launch/routing/agent-session-launch-plan'
import type { AgentComboboxSurfaceRows } from '@/components/agent/agent-combobox-surface-items'
import type { SourceControlAgentActionDeliveryPlanState } from './SourceControlAgentActionDialogForm'

export type SourceControlAgentScopeNote = {
  effectiveAgentLabel: string
  globalAgentLabel: string
}

export type UseSourceControlAgentActionDialogResult = {
  handleOpenChange: (nextOpen: boolean) => void
  hasUnsavedDraft: boolean
  agentScopeNote: SourceControlAgentScopeNote | null
  agentOptions: ReturnType<typeof getAgentCatalog>
  selectedAgent: TuiAgent | null
  hasEnabledAgents: boolean
  detecting: boolean
  surfaceRows: AgentComboboxSurfaceRows & {
    launchSelection?: CurrentActionSelection
    worktreeId?: string
  }
  statusCopy: string | null
  agentArgs: string
  /** False when this launch would be a structured native chat session, which reads no CLI arguments. */
  agentArgsApply: boolean
  recipe: SelectedSourceControlActionRecipe
  commandTemplate: string
  saveLaunchRecipe: boolean
  saveTargetValue: string
  saveTargets: { value: string; label: string }[]
  settings: ReturnType<typeof useAppStore.getState>['settings']
  repo: ReturnType<typeof useRepoById>
  deliveryPlan: SourceControlAgentActionDeliveryPlanState
  canStart: boolean
  isStarting: boolean
  isCreateAccepted: boolean
  onAgentPick: (
    agent: TuiAgent,
    surface?: AgentLaunchSurface,
    draft?: AgentPickerDraft,
    entry?: AgentPickerEntry
  ) => void
  onAgentArgsChange: (value: string) => void
  onCommandTemplateChange: (value: string) => void
  onSaveLaunchRecipeChange: (value: boolean) => void
  onSaveAgentDefaultChange: (value: string) => void
  handleStart: () => Promise<void>
}
