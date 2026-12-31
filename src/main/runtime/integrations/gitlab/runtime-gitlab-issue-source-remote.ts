import type { Repo } from '#shared/repository/repo-types'
import { listCachedRemoteNames } from '../../../git/remotes/remote-name-listing'
import { getDefaultRemote } from '../../../git/remotes/repo-remote-queries'
import { getProjectResolutionForRemote } from '../../../gitlab/projects/gitlab-project-ref-resolution'
import { getGlabKnownHosts } from '../../../gitlab/projects/gitlab-known-host-probe'

export async function resolveRuntimeGitLabIssueSourceRemote(
  repoPath: string,
  preference?: Repo['issueSourcePreference'],
  localGitOptions: { wslDistro?: string } = {}
): Promise<string> {
  const knownHosts = await getGlabKnownHosts(null, localGitOptions)
  const localGitOptionArgs =
    Object.keys(localGitOptions).length > 0 ? ([localGitOptions] as const) : []
  // An unsettled remote keeps its place, so the caller reports it instead of reading another project.
  const isIssueSource = async (remote: string): Promise<boolean> => {
    const { project, settled } = await getProjectResolutionForRemote(
      repoPath,
      remote,
      knownHosts,
      null,
      ...localGitOptionArgs
    )
    return project !== null || !settled
  }
  if (preference === 'origin') {
    if (await isIssueSource('origin')) {
      return 'origin'
    }
    throw new Error('No GitLab project found for origin.')
  }
  if (preference === 'upstream') {
    if (await isIssueSource('upstream')) {
      return 'upstream'
    }
    if (await isIssueSource('origin')) {
      return 'origin'
    }
    throw new Error('No GitLab project found for upstream or origin.')
  }
  if (await isIssueSource('upstream')) {
    return 'upstream'
  }
  if (await isIssueSource('origin')) {
    return 'origin'
  }
  // Match Tasks' resolveIssueSource: glab prioritizes a remote named gitlab over other nonstandard names.
  const remotes = await listCachedRemoteNames(repoPath, null, localGitOptions)
  const otherRemotes = (remotes ?? [])
    .filter((name) => name !== 'origin' && name !== 'upstream')
    .sort((a, b) => Number(b === 'gitlab') - Number(a === 'gitlab'))
  for (const remote of otherRemotes) {
    if (await isIssueSource(remote)) {
      return remote
    }
  }
  return getDefaultRemote(repoPath, localGitOptions)
}
