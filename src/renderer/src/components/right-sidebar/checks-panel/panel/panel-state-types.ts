import type { SourceControlAgentActionDialogProps } from '../../source-control/ai/SourceControlAgentActionDialog'
import type { HostedReviewCreationEligibility } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { PendingPRCommentAiAck } from '../comments/pr-comments-ai-launch-ack'
import type { SourceControlLaunchActionId } from '../../../../../../shared/source-control/ai/recipes/source-control-ai-actions'
import type { SourceControlActionTemplateVariables } from '../../../../../../shared/source-control/ai/recipes/source-control-ai-action-variables'

export type HostedReviewCreationSnapshot = {
  requestKey: string
  contextKey: string
  repoId: string
  worktreeId: string | null
  branch: string
  requestStartedAt: number
  completedAt: number
  gitFingerprint: string
  data: HostedReviewCreationEligibility
}

export type ChecksAgentComposerState = {
  actionId: SourceControlLaunchActionId
  title: string
  description: string
  prompt: string
  templateVariables?: SourceControlActionTemplateVariables
  launchSource: 'conflict_resolution' | 'task_page'
  launchContext?: Partial<SourceControlAgentActionDialogProps>
  commentResolution?: PendingPRCommentAiAck
}
