import type { GitPushTarget } from '#shared/worktree/types'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { errorMessage } from '#shared/errors/error-message'
import {
  isSafeGitLabRemoteUrl,
  isSafePushTargetRemoteUrl
} from '#shared/git/remotes/git-push-target-validation'
import { glabExecFileAsync } from '../../git/command-runner/hosted-cli/glab-exec-file'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { sanitizeRemoteName } from '../../github/client/lookup/pull-request-push-target'
import { remoteUrlUsesSshTransport } from '../../github/repositories/github-remote-identity-parsing'
import { getGlabKnownHosts, type LocalGitExecOptions } from '../projects/gitlab-known-host-probe'
import {
  getProjectRefForRemote,
  glabHostnameArgs,
  glabProjectExecOptions
} from '../projects/gitlab-project-ref-resolution'
import { encodedProject } from '../projects/project-path-encoding'
import { acquire, release } from '../requests/glab-request-admission'

// Creating the workspace waits for this; a later lookup can still find the fork.
const PUSH_TARGET_TIMEOUT_MS = 10_000

type MergeRequestSource = {
  source_branch?: string
  source_project_id?: number | null
  target_project_id?: number
}

type SourceProject = {
  path_with_namespace?: string
  ssh_url_to_repo?: string
  http_url_to_repo?: string
}

/** Prefers the main project's transport, whose credentials are already set up. */
function pickForkUrl(mainUrl: string, project: SourceProject): string | undefined {
  const { ssh_url_to_repo: sshUrl, http_url_to_repo: httpUrl } = project
  return [...(remoteUrlUsesSshTransport(mainUrl) ? [sshUrl] : []), httpUrl].find(
    (url) => url !== undefined && (isSafePushTargetRemoteUrl(url) || isSafeGitLabRemoteUrl(url))
  )
}

async function readPushTarget(
  repoPath: string,
  remote: string,
  mrIid: number,
  localGitOptions: LocalGitExecOptions,
  signal: AbortSignal
): Promise<GitPushTarget | null> {
  const knownHosts = await getGlabKnownHosts(null, localGitOptions)
  const projectRefOf = (name: string) =>
    getProjectRefForRemote(repoPath, name, knownHosts, null, localGitOptions)
  const projectRef = await projectRefOf(remote)
  if (!projectRef) {
    return null
  }
  const readApi = async <T>(path: string): Promise<T> => {
    await acquire()
    try {
      const { stdout } = await glabExecFileAsync(
        ['api', ...glabHostnameArgs(projectRef, repoPath, null, localGitOptions), path],
        { ...glabProjectExecOptions(repoPath, projectRef, null, localGitOptions), signal }
      )
      return JSON.parse(stdout)
    } finally {
      release()
    }
  }
  const mr = await readApi<MergeRequestSource>(
    `projects/${encodedProject(projectRef.path)}/merge_requests/${mrIid}`
  )
  const branchName = mr.source_branch?.trim()
  if (!branchName || !mr.source_project_id) {
    return null
  }
  if (mr.source_project_id === mr.target_project_id) {
    return { remoteName: remote, branchName }
  }
  const project = await readApi<SourceProject>(`projects/${mr.source_project_id}`)
  const path = project.path_with_namespace ?? ''
  const origin = await projectRefOf('origin')
  if (origin?.host === projectRef.host && origin.path.toLowerCase() === path.toLowerCase()) {
    return { remoteName: 'origin', branchName }
  }
  const { stdout } = await gitExecFileAsync(['remote', 'get-url', '--', remote], {
    cwd: repoPath,
    ...localGitOptions
  })
  const remoteUrl = pickForkUrl(stdout.trim(), project)
  const separator = path.lastIndexOf('/')
  return remoteUrl && separator > 0
    ? {
        remoteName: sanitizeRemoteName(path.slice(0, separator), path.slice(separator + 1)),
        branchName,
        remoteUrl
      }
    : null
}

/** Where a merge request's branch lives, or null when GitLab does not show its fork. Never rejects. */
export function getMergeRequestPushTarget(
  repoPath: string,
  remote: string,
  mrIid: number,
  localGitOptions: LocalGitExecOptions
): Promise<GitPushTarget | null> {
  const signal = AbortSignal.timeout(PUSH_TARGET_TIMEOUT_MS)
  const reading = readPushTarget(repoPath, remote, mrIid, localGitOptions, signal).catch(
    (error: unknown) => {
      console.warn(`[gitlab] failed to find the fork of MR !${mrIid}:`, errorMessage(error))
      return null
    }
  )
  return withTimeout(reading, PUSH_TARGET_TIMEOUT_MS, null)
}
