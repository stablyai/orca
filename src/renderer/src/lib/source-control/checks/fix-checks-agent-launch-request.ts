import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import type { WorkspaceSource as WorkspaceCreateTelemetrySource } from '../../../../../shared/workspace/creation/workspace-source'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { LaunchSource } from '../../../../../shared/telemetry/schemas/telemetry-property-schemas'

export type StartFixChecksAgentArgs = {
  repoId: string
  basePrompt: string
  item?: GitHubWorkItem
  worktreeId?: string | null
  /** The copy the user acted on; a workspace id alone can name one on two hosts. */
  workspaceHostId?: ExecutionHostId
  /** Start behind the user's view if they went to another workspace in the meantime. */
  keepsViewIfLeft?: true
  /** For a page of its own: start behind the user's view if they are no longer on it. */
  isStillOnPage?: () => boolean
  groupId?: string | null
  launchSource: LaunchSource
  telemetrySource?: WorkspaceCreateTelemetrySource
  openModalFallback?: () => void
  onSetupRequired?: () => void
}
