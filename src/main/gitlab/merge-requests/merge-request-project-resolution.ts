import type { IssueSourcePreference } from '../../../shared/repository/repo-types'
import {
  getGlabKnownHosts,
  getGlabPartialHosts,
  glabRunKey,
  type LocalGitExecOptions
} from '../projects/gitlab-known-host-probe'
import { resolveAuthorizedGlabProjectRef } from '../projects/glab-host-trust'
import { resolveIssueSource } from '../issues/gitlab-issue-source-resolution'
import { glabRepoFlag } from '../projects/ssh-aliased-glab-hosts'
import {
  DEFAULT_GITLAB_HOSTS,
  normalizeGitLabHost,
  type ProjectRef
} from '../projects/project-ref-parser'

export async function resolveExactGitLabReviewProject(
  projectRef: ProjectRef | null | undefined,
  connectionId?: string | null,
  localGitOptions?: LocalGitExecOptions
): Promise<ProjectRef | null> {
  if (typeof projectRef?.host !== 'string' || typeof projectRef.path !== 'string') {
    return null
  }
  const host = normalizeGitLabHost(projectRef.host)
  const path = projectRef.path.trim()
  if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d+)?$/.test(host) || !path) {
    return null
  }
  // Probe the existing credential inventory without passing the untrusted hostname to glab.
  if (
    host !== DEFAULT_GITLAB_HOSTS[0] &&
    !(await getGlabKnownHosts(connectionId, localGitOptions)).includes(host) &&
    !getGlabPartialHosts(connectionId, localGitOptions).includes(host)
  ) {
    return null
  }
  return { ...projectRef, host, path }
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
  const projectRef = explicitProjectRef
    ? await resolveAuthorizedGlabProjectRef(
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
  return fn(
    projectRef,
    glabRepoFlag(projectRef, glabRunKey(repoPath, connectionId, localGitOptions))
  )
}
