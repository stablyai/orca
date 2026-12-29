import type { IssueSourcePreference } from '../../../shared/repository/repo-types'
import {
  getGlabKnownHosts,
  glabRunKey,
  type LocalGitExecOptions
} from '../projects/gitlab-known-host-probe'
import { resolveAuthorizedGlabProjectRef } from '../projects/glab-host-trust'
import { resolveIssueSource } from '../issues/gitlab-issue-source-resolution'
import { glabRepoFlag } from '../projects/ssh-aliased-glab-hosts'
import type { ProjectRef } from '../projects/project-ref-parser'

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
