import { getLinearIssueWorkspaceName } from '../../../../../../shared/workspace/naming/workspace-name'
import type { LinearIssue } from '../../../../../../shared/linear/issue-types'
import { getUsableLinearBranchName } from '../../../../../../shared/new-workspace/workspace-source'

export function buildLinearIssueBranchName(issue: LinearIssue): string {
  return getUsableLinearBranchName(issue.branchName) ?? getLinearIssueWorkspaceName(issue)
}
