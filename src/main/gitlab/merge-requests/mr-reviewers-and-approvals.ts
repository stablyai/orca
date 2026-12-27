import type {
  GitLabAssignableUser,
  GitLabMRApprovalState
} from '../../../shared/gitlab/gitlab-types'
import { mapGitLabUser, type GitLabRawUser } from '../projects/gitlab-assignable-user-mapping'
import { encodedProject } from '../projects/project-path-encoding'
import { glabHostnameArgs, glabProjectExecOptions } from '../projects/gitlab-project-ref-resolution'
import { glabExecFileAsync } from '../../git/command-runner/hosted-cli/glab-exec-file'
import { fetchAllGitLabPages } from '../requests/gitlab-paginated-list'
import type { LocalGitExecOptions } from '../projects/gitlab-known-host-probe'
import type { ProjectRef } from '../projects/project-ref-parser'

export async function fetchMRReviewers(
  repoPath: string,
  projectRef: ProjectRef,
  iid: number,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<GitLabAssignableUser[]> {
  // Paginate all reviewer pages so full-replacement reviewer updates never truncate MRs with >20 reviewers.
  const data = await fetchAllGitLabPages<{ user?: GitLabRawUser | null }>(
    repoPath,
    projectRef,
    `projects/${encodedProject(projectRef.path)}/merge_requests/${iid}/reviewers`,
    connectionId,
    localGitOptions
  )
  return data
    .map((entry) => mapGitLabUser(entry.user))
    .filter((u): u is GitLabAssignableUser => !!u)
}

export async function fetchMRApprovalState(
  repoPath: string,
  projectRef: ProjectRef,
  iid: number,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<GitLabMRApprovalState | undefined> {
  const [approvalsRes, stateRes] = await Promise.allSettled([
    glabExecFileAsync(
      [
        'api',
        ...glabHostnameArgs(projectRef, repoPath, connectionId, localGitOptions),
        `projects/${encodedProject(projectRef.path)}/merge_requests/${iid}/approvals`
      ],
      glabProjectExecOptions(repoPath, projectRef, connectionId, localGitOptions)
    ),
    glabExecFileAsync(
      [
        'api',
        ...glabHostnameArgs(projectRef, repoPath, connectionId, localGitOptions),
        `projects/${encodedProject(projectRef.path)}/merge_requests/${iid}/approval_state`
      ],
      glabProjectExecOptions(repoPath, projectRef, connectionId, localGitOptions)
    )
  ])
  if (approvalsRes.status === 'rejected' && stateRes.status === 'rejected') {
    return undefined
  }
  const approvals =
    approvalsRes.status === 'fulfilled'
      ? (JSON.parse(approvalsRes.value.stdout) as {
          approvals_required?: number | null
          approvals_left?: number | null
          approved_by?: { user?: GitLabRawUser | null }[]
        })
      : null
  const state: {
    rules?: {
      id?: number
      name?: string
      approvals_required?: number
      approved?: boolean
      approved_by?: unknown[]
    }[]
  } | null = stateRes.status === 'fulfilled' ? JSON.parse(stateRes.value.stdout) : null
  return {
    approvalsRequired:
      typeof approvals?.approvals_required === 'number' ? approvals.approvals_required : null,
    approvalsLeft: typeof approvals?.approvals_left === 'number' ? approvals.approvals_left : null,
    approvedBy: (approvals?.approved_by ?? [])
      .map((entry) => mapGitLabUser(entry.user))
      .filter((u): u is GitLabAssignableUser => !!u),
    rules: (state?.rules ?? []).map((rule) => ({
      id: rule.id ?? 0,
      name: rule.name ?? 'Approval rule',
      approvalsRequired: rule.approvals_required ?? 0,
      // GitLab marks a rule that needs nobody as approved before anyone approves.
      approved: Boolean(rule.approved && (rule.approvals_required || rule.approved_by?.length))
    }))
  }
}
