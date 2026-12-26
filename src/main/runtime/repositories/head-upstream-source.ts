import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import {
  gitExecOptions,
  type LocalGitExecOptions
} from '../../git/refs/resolution/repo-default-base-ref'
import type { RemoteTrackingBase } from './runtime-remote-fetch-controller'

/** The server branch HEAD's upstream is fetched from; a custom fetch mapping can rename it locally. */
export async function resolveHeadUpstreamSource(
  repoPath: string,
  gitOptions: LocalGitExecOptions
): Promise<Pick<RemoteTrackingBase, 'remote' | 'branch'> | undefined> {
  const options = gitExecOptions(repoPath, gitOptions)
  const head = await gitExecFileAsync(['symbolic-ref', '--quiet', 'HEAD'], options)
  const source = await gitExecFileAsync(
    ['for-each-ref', '--format=%(upstream:remotename)%00%(upstream:remoteref)', head.stdout.trim()],
    options
  )
  const [remote, ref] = source.stdout.trim().split('\0')
  return remote && ref?.startsWith('refs/heads/')
    ? { remote, branch: ref.slice('refs/heads/'.length) }
    : undefined
}
