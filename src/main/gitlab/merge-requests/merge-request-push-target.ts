import type { GitPushTarget } from '#shared/worktree/types'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { errorMessage } from '#shared/errors/error-message'
import { isSafePushTargetRemoteUrl } from '#shared/git/remotes/git-push-target-validation'
import { glabExecFileAsync } from '../../git/command-runner/hosted-cli/glab-exec-file'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { sanitizeRemoteName } from '../../github/client/lookup/pull-request-push-target'
import { getGlabKnownHosts, type LocalGitExecOptions } from '../projects/gitlab-known-host-probe'
import {
  getProjectRefForRemote,
  glabHostnameArgs,
  glabProjectExecOptions
} from '../projects/gitlab-project-ref-resolution'
import { encodedProject } from '../projects/project-path-encoding'
import { acquire, release } from '../requests/glab-request-admission'
import { readReviewProjectIdentity } from './review-project-identity'

// Creating the workspace waits for this lookup.
const FORK_LOOKUP_TIMEOUT_MS = 10_000

type ForkMergeRequest = { repoPath: string; remote: string; mrIid: number; branchName: string }

async function findForkPushTarget(
  { repoPath, remote, mrIid, branchName }: ForkMergeRequest,
  gitOptions: LocalGitExecOptions
): Promise<GitPushTarget | undefined> {
  const knownHosts = await getGlabKnownHosts(null, gitOptions)
  const projectOf = (name: string) =>
    getProjectRefForRemote(repoPath, name, knownHosts, null, gitOptions)
  const project = await projectOf(remote)
  if (!project) {
    return undefined
  }
  await acquire()
  let forkPath: string
  try {
    const { stdout } = await glabExecFileAsync(
      [
        'api',
        ...glabHostnameArgs(project, repoPath, null, gitOptions),
        `projects/${encodedProject(project.path)}/merge_requests/${mrIid}`
      ],
      glabProjectExecOptions(repoPath, project, null, gitOptions)
    )
    const { source_project_id: forkId }: { source_project_id?: number | null } = JSON.parse(stdout)
    if (!forkId) {
      return undefined
    }
    const fork = { ...project, path: String(forkId) }
    forkPath = (await readReviewProjectIdentity(repoPath, fork, null, gitOptions)).path
  } finally {
    release()
  }
  if ((await projectOf('origin'))?.path.toLowerCase() === forkPath.toLowerCase()) {
    return undefined
  }
  const { stdout: projectUrl } = await gitExecFileAsync(['remote', 'get-url', '--', remote], {
    cwd: repoPath,
    ...gitOptions
  })
  // The main project's own URL keeps its host, transport and SSH alias for the fork.
  const [prefix, suffix] = projectUrl.trim().split(project.path)
  const remoteUrl = `${prefix}${forkPath}.git`
  if (suffix === undefined || !isSafePushTargetRemoteUrl(remoteUrl)) {
    return undefined
  }
  const [owner, repo] = forkPath.split('/')
  return { remoteName: sanitizeRemoteName(owner, repo), branchName, remoteUrl }
}

/** Never rejects: without the fork's address the workspace is created as before. */
export function getForkMergeRequestPushTarget(
  mergeRequest: ForkMergeRequest,
  gitOptions: LocalGitExecOptions
): Promise<GitPushTarget | undefined> {
  const finding = findForkPushTarget(mergeRequest, gitOptions).catch((error: unknown) => {
    console.warn(
      `[gitlab] failed to find the fork of MR !${mergeRequest.mrIid}:`,
      errorMessage(error)
    )
    return undefined
  })
  return withTimeout(finding, FORK_LOOKUP_TIMEOUT_MS, undefined)
}
