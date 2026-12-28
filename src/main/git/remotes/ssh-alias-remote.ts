import {
  rawSshTransportHost,
  userlessScpHost
} from '../../github/repositories/github-remote-identity-parsing'
import { resolveSshConfigHostname } from '../../github/repositories/github-ssh-host-alias-resolution'
import type { LocalGitExecOptions } from '../refs/resolution/repo-default-base-ref'
import { parseHostedRemote, type HostedRemote } from './hosted-remote-url'

/** The public forge repository behind a host that `~/.ssh/config` names, as in `git@github-work:owner/repo`. */
export async function resolveSshAliasRemote(
  repoPath: string,
  remoteUrl: string,
  options: LocalGitExecOptions = {}
): Promise<HostedRemote | null> {
  const alias = rawSshTransportHost(remoteUrl) ?? userlessScpHost(remoteUrl)
  if (!alias) {
    return null
  }
  const { hostname } = await resolveSshConfigHostname(alias, {
    repoPath,
    wslDistro: options.wslDistro
  })
  return hostname ? parseHostedRemote(remoteUrl, hostname) : null
}
