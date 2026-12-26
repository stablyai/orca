import { listCachedRemoteNames, shouldProbeGitRemote } from '../../git/remotes/remote-name-listing'
import type { IssueSourcePreference } from '../../../shared/repository/repo-types'
import { readLocalGitConfigSignature } from '../../github/repositories/local-git-config-signature'
import { getProjectResolutionForRemoteWithSignature } from '../projects/gitlab-project-ref-resolution'
import type { LocalGitExecOptions } from '../projects/gitlab-known-host-probe'
import type { ProjectRef } from '../projects/project-ref-parser'

export async function getIssueProjectRef(
  repoPath: string,
  knownHosts?: readonly string[],
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<ProjectRef | null> {
  return getIssueProjectRefWithSignature(
    readLocalGitConfigSignature({ repoPath, connectionId, ...localGitOptions }),
    repoPath,
    knownHosts,
    connectionId,
    localGitOptions
  )
}

async function getIssueProjectRefWithSignature(
  initialSignature: Promise<string | undefined>,
  repoPath: string,
  knownHosts?: readonly string[],
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<ProjectRef | null> {
  const originPromise = getProjectResolutionForRemoteWithSignature(
    initialSignature,
    repoPath,
    'origin',
    knownHosts,
    connectionId,
    localGitOptions
  )
  if (await shouldProbeGitRemote(repoPath, 'upstream', connectionId, localGitOptions)) {
    const upstream = await getProjectResolutionForRemoteWithSignature(
      initialSignature,
      repoPath,
      'upstream',
      knownHosts,
      connectionId,
      localGitOptions
    )
    if (upstream.project || !upstream.settled) {
      return upstream.project
    }
  }
  const origin = await originPromise
  if (origin.project || !origin.settled) {
    return origin.project
  }
  return getProjectRefForOtherRemote(
    initialSignature,
    repoPath,
    knownHosts,
    connectionId,
    localGitOptions
  )
}

// Match glab project inference even when remotes use nonstandard names.
async function getProjectRefForOtherRemote(
  initialSignature: Promise<string | undefined>,
  repoPath: string,
  knownHosts?: readonly string[],
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<ProjectRef | null> {
  const remotes = await listCachedRemoteNames(repoPath, connectionId, localGitOptions)
  const otherRemotes = (remotes ?? []).filter((name) => name !== 'origin' && name !== 'upstream')
  // glab prioritizes a remote named gitlab.
  otherRemotes.sort((a, b) => Number(b === 'gitlab') - Number(a === 'gitlab'))
  for (const remoteName of otherRemotes) {
    const { project, settled } = await getProjectResolutionForRemoteWithSignature(
      initialSignature,
      repoPath,
      remoteName,
      knownHosts,
      connectionId,
      localGitOptions
    )
    if (project || !settled) {
      return project
    }
  }
  return null
}

export type ResolvedIssueSource = {
  source: ProjectRef | null
  /** True when explicit upstream is gone and resolver fell back to origin. */
  fellBack: boolean
}

export async function resolveIssueSource(
  repoPath: string,
  preference: IssueSourcePreference | undefined,
  knownHosts?: readonly string[],
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<ResolvedIssueSource> {
  const initialSignature = readLocalGitConfigSignature({
    repoPath,
    connectionId,
    ...localGitOptions
  })
  if (preference === 'upstream') {
    const upstream = await getProjectResolutionForRemoteWithSignature(
      initialSignature,
      repoPath,
      'upstream',
      knownHosts,
      connectionId,
      localGitOptions
    )
    if (upstream.project || !upstream.settled) {
      return { source: upstream.project, fellBack: false }
    }
    const { project: origin } = await getProjectResolutionForRemoteWithSignature(
      initialSignature,
      repoPath,
      'origin',
      knownHosts,
      connectionId,
      localGitOptions
    )
    return { source: origin, fellBack: origin !== null }
  }
  if (preference === 'origin') {
    const { project } = await getProjectResolutionForRemoteWithSignature(
      initialSignature,
      repoPath,
      'origin',
      knownHosts,
      connectionId,
      localGitOptions
    )
    return { source: project, fellBack: false }
  }
  return {
    source: await getIssueProjectRefWithSignature(
      initialSignature,
      repoPath,
      knownHosts,
      connectionId,
      localGitOptions
    ),
    fellBack: false
  }
}
