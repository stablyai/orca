import type { LinearIssueSummary } from '../../../../shared/linear/agent-result-types'
import type { LinearIssueWriteRecord } from '../../../linear/issues/linear-issue-write-support'

export type LinearAgentWriteTarget = {
  issue: LinearIssueSummary
  workspaceId: string
  record?: LinearIssueWriteRecord
}
