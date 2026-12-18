import type { GitLabAssignableUser } from '../../../shared/gitlab/gitlab-types'
import type { ProjectRef } from './project-ref-parser'
import type {
  HostedReviewLabel,
  HostedReviewReviewerCandidates
} from '../../../shared/rpc-contract/source-control/hosted-review-params'
import { resolveExactGitLabReviewProject } from '../merge-requests/merge-request-project-resolution'
import type { IssueSourcePreference } from '../../../shared/repository/repo-types'
import { mapGitLabUser, type GitLabRawUser } from './gitlab-assignable-user-mapping'
import { acquire, release } from '../requests/glab-request-admission'
import { getGlabKnownHosts, type LocalGitExecOptions } from './gitlab-known-host-probe'
import { resolveIssueSource } from '../issues/gitlab-issue-source-resolution'
import { fetchAllGitLabPages } from '../requests/gitlab-paginated-list'
import { encodedProject } from './project-path-encoding'

type GitLabRawLabel = { name?: string | null; color?: string | null } | null

export async function listLabels(
  repoPath: string,
  preference?: IssueSourcePreference,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<string[]> {
  const knownHosts = await getGlabKnownHosts(connectionId, localGitOptions)
  const { source: projectRef } = await resolveIssueSource(
    repoPath,
    preference,
    knownHosts,
    connectionId,
    localGitOptions
  )
  if (!projectRef) {
    return []
  }
  await acquire()
  try {
    return (await fetchProjectLabels(repoPath, projectRef, connectionId, localGitOptions)).map(
      (label) => label.name
    )
  } catch {
    return []
  } finally {
    release()
  }
}

async function fetchProjectLabels(
  repoPath: string,
  projectRef: ProjectRef,
  connectionId: string | null | undefined,
  localGitOptions: LocalGitExecOptions,
  pinHost = false
): Promise<HostedReviewLabel[]> {
  const labels = await fetchAllGitLabPages<GitLabRawLabel>(
    repoPath,
    projectRef,
    `projects/${encodedProject(projectRef.path)}/labels`,
    connectionId,
    localGitOptions,
    undefined,
    { pinHost }
  )
  return labels.flatMap((label) =>
    label?.name ? [{ name: label.name, color: label.color ?? '' }] : []
  )
}

/** Label choices for one exact merge request's project, including inherited group labels. */
export async function readGitLabLabelCandidates(
  repoPath: string,
  projectRef: ProjectRef,
  connectionId: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<HostedReviewLabel[]> {
  const project = await resolveExactGitLabReviewProject(projectRef, connectionId, localGitOptions)
  if (!project) {
    throw new Error('Could not resolve the GitLab merge request project.')
  }
  await acquire()
  try {
    return await fetchProjectLabels(repoPath, project, connectionId, localGitOptions, true)
  } finally {
    release()
  }
}

const CHOICES_BUDGET_MS = 25_000

/** Reviewer choices for one exact merge request project: inherited members, people only. */
export async function readGitLabReviewerCandidates(
  repoPath: string,
  projectRef: ProjectRef,
  connectionId: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<HostedReviewReviewerCandidates> {
  const project = await resolveExactGitLabReviewProject(projectRef, connectionId, localGitOptions)
  if (!project) {
    throw new Error('Could not resolve the GitLab merge request project.')
  }
  await acquire()
  try {
    const members = await fetchAllGitLabPages<GitLabRawUser | null>(
      repoPath,
      project,
      `projects/${encodedProject(project.path)}/members/all`,
      connectionId,
      localGitOptions,
      // Finish inside the 30 s client timeout so the operation slot is released with it.
      AbortSignal.timeout(CHOICES_BUDGET_MS),
      { pinHost: true, maxPages: 10, deadline: Date.now() + CHOICES_BUDGET_MS }
    )
    // A member of both the project and a parent group is listed once per membership.
    const users = new Map<number, { login: string; avatarUrl: string; id: number }>()
    for (const member of members) {
      const user = mapGitLabUser(member)
      if (user && typeof user.id === 'number') {
        users.set(user.id, { login: user.username, avatarUrl: user.avatarUrl, id: user.id })
      }
    }
    return { users: [...users.values()], teams: null }
  } finally {
    release()
  }
}

export async function listAssignableUsers(
  repoPath: string,
  preference?: IssueSourcePreference,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<GitLabAssignableUser[]> {
  const knownHosts = await getGlabKnownHosts(connectionId, localGitOptions)
  const { source: projectRef } = await resolveIssueSource(
    repoPath,
    preference,
    knownHosts,
    connectionId,
    localGitOptions
  )
  if (!projectRef) {
    return []
  }
  await acquire()
  try {
    // Include members inherited from parent groups, where assignable project users commonly originate.
    const members = await fetchAllGitLabPages<GitLabRawUser | null>(
      repoPath,
      projectRef,
      `projects/${encodedProject(projectRef.path)}/members/all`,
      connectionId,
      localGitOptions
    )
    return members.map(mapGitLabUser).filter((user): user is GitLabAssignableUser => user !== null)
  } catch {
    return []
  } finally {
    release()
  }
}
