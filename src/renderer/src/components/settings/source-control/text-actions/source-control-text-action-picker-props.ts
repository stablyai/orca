import type { SourceControlAiModelEdits } from '#shared/source-control/ai/settings/source-control-ai-action-model-edits'
import type { AiActionId } from '#shared/source-control/ai/recipes/source-control-ai-actions'
import type {
  RepoSourceControlAiOverrides,
  SourceControlAiModelChoice,
  SourceControlAiSettings,
  SourceControlAiSettingsPatch
} from '#shared/source-control/ai/settings/source-control-ai-settings-types'
import type { ActionRecipeDraftValue } from '../source-control-ai-action-recipe-draft'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { Repo } from '#shared/repository/repo-types'

export type TextModelChange = (
  choice: SourceControlAiModelChoice | undefined,
  agentArgs: string,
  edits: SourceControlAiModelEdits | undefined
) => void

export type TextActionPickerProps = {
  actionId: AiActionId
  agent: TuiAgent | 'custom' | null
  source?: SourceControlAiSettings
  /** The selected host's row, on a repository card. */
  repo?: Repo
  repoAi?: RepoSourceControlAiOverrides
  /** Paired remote host environment ID when editing that host's global text action (#72122). */
  remoteEnvironmentId?: string
  /** Host's own defaultTuiAgent / disabledTuiAgents when editing a remote host (#72122). */
  hostDefaultTuiAgent?: TuiAgent | 'blank' | null
  hostDisabledTuiAgents?: TuiAgent[]
  /** The settings catalog receiving discovered models: a remote host's own or this device's. */
  modelDiscoveryCatalog?: 'this-device' | 'host'
  draft: ActionRecipeDraftValue
  draftScope?: object
  disabled?: boolean
  defaultAgentLabel?: string
  /** Whether following this default agent runs its draft Model and Effort, so the label shows them. */
  defaultAgentRunsPick?: (agent: TuiAgent) => boolean
  onAgentChange: (value: string) => void
  onChange?: TextModelChange
  /** Saves model lists the CLI reports; without it the menu shows only saved lists. */
  writeSourceControlAiSettings?: (patch: SourceControlAiSettingsPatch) => Promise<void>
}
