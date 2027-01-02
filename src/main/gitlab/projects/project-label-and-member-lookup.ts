import type { GitLabAssignableUser } from '../../../shared/gitlab/gitlab-types'
import type {
  HostedReviewLabel,
  HostedReviewReviewerCandidates
} from '#shared/rpc-contract/source-control/hosted-review-params'
import type { IssueSourcePreference } from '../../../shared/repository/repo-types'
import { raceWithSignal } from '../../git/command-runner/process-capture/abort-error'
import { resolveExactGitLabReviewProject } from '../merge-requests/merge-request-project-resolution'
import { mapGitLabUser, type GitLabRawUser } from './gitlab-assignable-user-mapping'
import { acquire, release } from '../requests/glab-request-admission'
import { getGlabKnownHosts, type LocalGitExecOptions } from './gitlab-known-host-probe'
import { resolveIssueSource } from '../issues/gitlab-issue-source-resolution'
import { consumeGitLabPages, fetchAllGitLabPages } from '../requests/gitlab-paginated-list'
import { encodedProject } from './project-path-encoding'
import type { ProjectRef } from './project-ref-parser'

type GitLabRawLabel = { name?: string | null } | null

// Cap candidate pagination at 2,000 labels (20 * 100) so sequential next-page headers cannot spin.
const LABEL_CANDIDATES_MAX_PAGES = 20

function parseGitLabLabelCandidate(row: unknown): HostedReviewLabel {
  if (typeof row !== 'object' || row === null || Array.isArray(row)) {
    throw new Error('Could not read the GitLab project labels.')
  }
  const name = Reflect.get(row, 'name')
  const color = Reflect.get(row, 'color')
  if (
    typeof name !== 'string' ||
    !name ||
    (color !== undefined && color !== null && typeof color !== 'string')
  ) {
    throw new Error('Could not read the GitLab project labels.')
  }
  return { name, color: color ?? '' }
}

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
    const labels = await fetchAllGitLabPages<GitLabRawLabel>(
      repoPath,
      projectRef,
      `projects/${encodedProject(projectRef.path)}/labels`,
      connectionId,
      localGitOptions
    )
    return labels.flatMap((label) => (label?.name ? [label.name] : []))
  } catch (error) {
    throw new Error('Failed to load labels', { cause: error })
  } finally {
    release()
  }
}

/** Label choices for one exact merge request's project, including inherited group labels. */
export async function readGitLabLabelCandidates(
  repoPath: string,
  projectRef: ProjectRef,
  connectionId: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<HostedReviewLabel[]> {
  const project = await resolveExactGitLabReviewProject(
    repoPath,
    projectRef,
    connectionId,
    localGitOptions
  )
  if (!project) {
    throw new Error('Could not resolve the GitLab merge request project.')
  }
  await acquire()
  try {
    const labels: HostedReviewLabel[] = []
    await consumeGitLabPages<unknown>(
      repoPath,
      project,
      `projects/${encodedProject(project.path)}/labels`,
      connectionId,
      localGitOptions,
      (page) => {
        for (const row of page) {
          labels.push(parseGitLabLabelCandidate(row))
        }
      },
      undefined,
      { maxPages: LABEL_CANDIDATES_MAX_PAGES }
    )
    return labels
  } finally {
    release()
  }
}

const CHOICES_BUDGET_MS = 25_000
const REVIEWER_CANDIDATES_MAX_PAGES = 10
const REVIEWER_CANDIDATES_MAX_USERS = REVIEWER_CANDIDATES_MAX_PAGES * 100

function choicesDeadlineError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) {
    return signal.reason
  }
  const error = new Error('Timed out loading GitLab reviewer choices.')
  error.name = 'AbortError'
  return error
}

/** Reviewer choices for one exact merge request project: inherited members, people only. */
export async function readGitLabReviewerCandidates(
  repoPath: string,
  projectRef: ProjectRef,
  connectionId: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<HostedReviewReviewerCandidates> {
  // Finish inside the 30 s client timeout, covering host resolution, slot wait, and paging.
  const deadlineAt = Date.now() + CHOICES_BUDGET_MS
  const deadlineController = new AbortController()
  const deadlineTimer = setTimeout(() => {
    deadlineController.abort(choicesDeadlineError(deadlineController.signal))
  }, CHOICES_BUDGET_MS)
  try {
    const project = await raceWithSignal(
      resolveExactGitLabReviewProject(repoPath, projectRef, connectionId, localGitOptions),
      deadlineController.signal,
      () => choicesDeadlineError(deadlineController.signal)
    )
    if (!project) {
      throw new Error('Could not resolve the GitLab merge request project.')
    }
    const remainingBeforeAcquire = deadlineAt - Date.now()
    if (deadlineController.signal.aborted || remainingBeforeAcquire <= 0) {
      throw new Error('Timed out waiting for a GitLab operation slot.')
    }
    await acquire(remainingBeforeAcquire)
    try {
      if (deadlineController.signal.aborted || Date.now() >= deadlineAt) {
        throw new Error('Timed out loading GitLab reviewer choices.')
      }
      const members = await fetchAllGitLabPages<GitLabRawUser | null>(
        repoPath,
        project,
        `projects/${encodedProject(project.path)}/members/all`,
        connectionId,
        localGitOptions,
        deadlineController.signal,
        {
          maxPages: REVIEWER_CANDIDATES_MAX_PAGES,
          maxItems: REVIEWER_CANDIDATES_MAX_USERS,
          deadline: deadlineAt,
          allowPartial: true
        }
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
  } finally {
    clearTimeout(deadlineTimer)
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
  } catch (error) {
    throw new Error('Failed to load assignees', { cause: error })
  } finally {
    release()
  }
}
