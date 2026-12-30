import { wslDistroForCommand } from '../../../shared/file-access/wsl-paths'
import { deriveOriginStandInRemoteName } from '../../../shared/git/remotes/git-remote-identity'
import { routeLocalGitOptions } from '../command-runner/host-routing/local-git-runtime-route'
import { listCachedRemoteNames, type RemoteNameListingGitOptions } from './remote-name-listing'
import { readCachedRemoteVerbose } from './remote-verbose-cache'

type StandInOptions = RemoteNameListingGitOptions & {
  requireVerifiedProbe?: boolean
  standIn?: string | null
}

async function readOriginStandInRemoteName(
  repoPath: string,
  connectionId: string | null | undefined,
  localGitOptions: StandInOptions
): Promise<string | null> {
  if (connectionId) {
    return null
  }
  const routed = routeLocalGitOptions({ cwd: repoPath, wslDistro: localGitOptions.wslDistro })
  const effectiveWslDistro = wslDistroForCommand(repoPath) ?? routed.wslDistro ?? undefined
  const routedListingOptions: RemoteNameListingGitOptions = {
    ...localGitOptions,
    ...(effectiveWslDistro ? { wslDistro: effectiveWslDistro } : {})
  }
  const names = await listCachedRemoteNames(repoPath, connectionId, routedListingOptions)
  if (!names && localGitOptions.requireVerifiedProbe) {
    throw new Error('Remote names are unavailable.')
  }
  if (!names?.some((name) => name !== 'origin' && name !== 'upstream')) {
    return null
  }
  try {
    const stdout = await readCachedRemoteVerbose(repoPath, {
      ...(effectiveWslDistro ? { wslDistro: effectiveWslDistro } : {}),
      ...(localGitOptions.admissionTier ? { admissionTier: localGitOptions.admissionTier } : {})
    })
    return deriveOriginStandInRemoteName(stdout)
  } catch {
    if (localGitOptions.requireVerifiedProbe) {
      throw new Error('Remote details are unavailable.')
    }
    return null
  }
}

/** Origin's GitHub role falls to the remote project identity reads when origin is missing or a local path. */
export async function resolveOriginWithStandIn<T>(
  repoPath: string,
  connectionId: string | null | undefined,
  localGitOptions: StandInOptions,
  resolveRemote: (remoteName: string) => Promise<T | null>
): Promise<T | null> {
  const origin = await resolveRemote('origin')
  if (origin !== null) {
    return origin
  }
  const standIn =
    localGitOptions.standIn === undefined
      ? await readOriginStandInRemoteName(repoPath, connectionId, localGitOptions)
      : localGitOptions.standIn
  return standIn ? resolveRemote(standIn) : null
}
