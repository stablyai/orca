import {
  listCachedRemoteNames,
  type RemoteNameListingGitOptions
} from '../../git/remotes/remote-name-listing'

export function hasExplicitGhRepo(env: NodeJS.ProcessEnv = process.env): boolean {
  const configured = env.GH_REPO
  return typeof configured === 'string' && configured.trim().length > 0
}

/** True only when a local repo has no ambient GH_REPO and its remote listing succeeded with zero remotes. */
export async function hasNoResolvableLocalGitRemotes(
  repoPath: string,
  connectionId?: string | null,
  localGitOptions: RemoteNameListingGitOptions = {},
  env: NodeJS.ProcessEnv = process.env
): Promise<boolean> {
  if (connectionId || hasExplicitGhRepo(env)) {
    return false
  }
  const remotes = await listCachedRemoteNames(repoPath, connectionId, localGitOptions)
  return remotes !== null && remotes.length === 0
}
