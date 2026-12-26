import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import {
  gitExecOptions,
  type LocalGitExecOptions
} from '../../git/refs/resolution/repo-default-base-ref'
import type { RemoteTrackingBase } from './runtime-remote-fetch-controller'

/** The server branch behind trackingRef; undefined if HEAD has switched off it or it is not a branch. */
export async function resolveHeadUpstreamSource(
  repoPath: string,
  trackingRef: string,
  gitOptions: LocalGitExecOptions
): Promise<Pick<RemoteTrackingBase, 'remote' | 'branch'> | undefined> {
  const options = gitExecOptions(repoPath, gitOptions)
  const head = await gitExecFileAsync(['symbolic-ref', '--quiet', 'HEAD'], options)
  const source = await gitExecFileAsync(
    [
      'for-each-ref',
      '--format=%(upstream)%00%(upstream:remotename)%00%(upstream:remoteref)',
      head.stdout.trim()
    ],
    options
  )
  const [upstream, remote, ref] = source.stdout.trim().split('\0')
  return upstream === trackingRef && remote && ref?.startsWith('refs/heads/')
    ? { remote, branch: ref.slice('refs/heads/'.length) }
    : undefined
}
