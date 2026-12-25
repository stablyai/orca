import {
  rawSshTransportHost,
  userlessScpHost
} from '../../github/repositories/github-remote-identity-parsing'
import { resolveSshConfigHostname } from '../../github/repositories/github-ssh-host-alias-resolution'
import type { LocalGitExecOptions } from '../refs/resolution/repo-default-base-ref'
import { parseHostedRemote, type HostedRemote } from './hosted-remote-url'

/** Like `parseHostedRemote`, but also reads a host that `~/.ssh/config` names, as in `git@github-work:owner/repo`. */
export async function resolveHostedRemote(
  repoPath: string,
  remoteUrl: string,
  options: LocalGitExecOptions = {}
): Promise<HostedRemote | null> {
  const direct = parseHostedRemote(remoteUrl)
  const alias = direct ? null : (rawSshTransportHost(remoteUrl) ?? userlessScpHost(remoteUrl))
  if (!alias) {
    return direct
  }
  const { hostname } = await resolveSshConfigHostname(alias, {
    repoPath,
    wslDistro: options.wslDistro
  })
  return hostname ? parseHostedRemote(remoteUrl, hostname) : null
}
