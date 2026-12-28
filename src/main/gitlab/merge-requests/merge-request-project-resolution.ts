import type { IssueSourcePreference } from '../../../shared/repository/repo-types'
import {
  getGlabKnownHosts,
  glabRunKey,
  type LocalGitExecOptions
} from '../projects/gitlab-known-host-probe'
import { resolveAuthorizedGlabProjectRef } from '../projects/glab-host-trust'
import { glabHostnameArgs } from '../projects/gitlab-project-ref-resolution'
import { resolveIssueSource } from '../issues/gitlab-issue-source-resolution'
import { glabRepoFlag, isAuthorizedGlabProject } from '../projects/ssh-aliased-glab-hosts'
import { normalizeGitLabHost, type ProjectRef } from '../projects/project-ref-parser'

export async function resolveExactGitLabReviewProject(
  repoPath: string,
  projectRef: ProjectRef | null | undefined,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<ProjectRef | null> {
  if (typeof projectRef?.host !== 'string' || typeof projectRef.path !== 'string') {
    return null
  }
  const host = normalizeGitLabHost(projectRef.host)
  const path = projectRef.path.trim()
  if (!host || !path) {
    return null
  }
  const project = await resolveAuthorizedGlabProjectRef(
    repoPath,
    { ...projectRef, host, path },
    connectionId,
    localGitOptions
  )
  if (!project) {
    return null
  }
  const runKey = glabRunKey(repoPath, connectionId, localGitOptions)
  // Refuse exact operations if the target host cannot be pinned in this execution context.
  if (
    !isAuthorizedGlabProject(project, runKey) ||
    glabHostnameArgs(project, repoPath, connectionId, localGitOptions).length === 0
  ) {
    return null
  }
  return project
}

export async function withProjectRef<T>(
  repoPath: string,
  preference: IssueSourcePreference | undefined,
  connectionId: string | null | undefined,
  explicitProjectRef: ProjectRef | null | undefined,
  fn: (projectRef: ProjectRef, repoFlag: string) => Promise<T>,
  fallback: T,
  localGitOptions: LocalGitExecOptions = {}
): Promise<T> {
  const runKey = glabRunKey(repoPath, connectionId, localGitOptions)
  const projectRef = explicitProjectRef
    ? isAuthorizedGlabProject(explicitProjectRef, runKey)
      ? explicitProjectRef
      : await resolveExactGitLabReviewProject(
          repoPath,
          explicitProjectRef,
          connectionId,
          localGitOptions
        )
    : (
        await resolveIssueSource(
          repoPath,
          preference,
          await getGlabKnownHosts(connectionId, localGitOptions),
          connectionId,
          localGitOptions
        )
      ).source
  if (!projectRef) {
    return fallback
  }
  return fn(projectRef, glabRepoFlag(projectRef, runKey))
}
