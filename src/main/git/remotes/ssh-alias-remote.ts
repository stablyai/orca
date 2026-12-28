import {
  rawSshTransportHost,
  userlessScpHost
} from '../../github/repositories/github-remote-identity-parsing'
import { resolveSshConfigHostname } from '../../github/repositories/github-ssh-host-alias-resolution'
import type { LocalGitExecOptions } from '../refs/resolution/repo-default-base-ref'
import { parseHostedRemote, type HostedRemote } from './hosted-remote-url'

/** `hostname` is null when ssh cannot tell. */
export type SshRemoteEndpoint = { alias: string; hostname: string | null; port: number }

/** The port an SSH URL names itself; it overrides the one in `~/.ssh/config`. */
export function sshUrlPort(remoteUrl: string): number | undefined {
  const port = /^(?:git\+ssh|ssh(?:\+git)?):\/\/[^/]*:(\d+)(?:\/|$)/i.exec(remoteUrl.trim())?.[1]
  return port ? Number(port) : undefined
}

/** Where `~/.ssh/config` sends an SSH remote; null for other transports. */
export async function resolveSshRemoteEndpoint(
  repoPath: string,
  remoteUrl: string,
  options: LocalGitExecOptions = {}
): Promise<SshRemoteEndpoint | null> {
  const alias = rawSshTransportHost(remoteUrl) ?? userlessScpHost(remoteUrl)
  if (!alias) {
    return null
  }
  const { hostname, port } = await resolveSshConfigHostname(alias, {
    repoPath,
    wslDistro: options.wslDistro
  })
  return { alias, hostname, port: sshUrlPort(remoteUrl) ?? port ?? 22 }
}

/** The public forge repository behind a host that `~/.ssh/config` names, as in `git@github-work:owner/repo`. */
export async function resolveSshAliasRemote(
  repoPath: string,
  remoteUrl: string,
  options: LocalGitExecOptions = {}
): Promise<HostedRemote | null> {
  const endpoint = await resolveSshRemoteEndpoint(repoPath, remoteUrl, options)
  return endpoint?.hostname ? parseHostedRemote(remoteUrl, endpoint.hostname) : null
}
