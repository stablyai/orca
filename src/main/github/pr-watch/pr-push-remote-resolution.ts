import { isLocalFilesystemRemote } from '#shared/git/remotes/git-remote-identity'
import type { PRInfo } from '#shared/github/pull-requests/pull-request-types'
import { decodeURIComponentOrOriginal } from '#shared/text/lenient-uri-decoding'
import { sshUrlPort } from '../../git/remotes/ssh-alias-remote'
import { observedHeadSshUrl } from '../client/lookup/pr-refresh-outcome-assembly'
import {
  effectiveGitHubRemoteHost,
  gitHubSshConfigHostAlias,
  parseGitHubRemoteIdentity,
  remoteUrlUsesSshTransport,
  userlessScpHost
} from '../repositories/github-remote-identity-parsing'
import { resolveSshConfigHostname } from '../repositories/github-ssh-host-alias-resolution'
import type { PushRemote } from './pr-chat-action-recorder'
import type { PRPendingActionRow, PRPendingObligation } from './pr-pending-actions'
import type { PRWatchWorkspace } from './pr-watch-types'

/** Resolve the printed push target before comparing it with the PR's own head repository. */
export async function resolvePushRemote(
  workspace: Pick<PRWatchWorkspace, 'checkoutPath' | 'connectionId' | 'wslDistro'>,
  evidence: Extract<PRPendingObligation, { kind: 'pushed' }>['evidence'],
  row: Pick<PRPendingActionRow, 'finishedAt' | 'attempts' | 'verifyDeadlineAt'>
): Promise<PushRemote | 'unknown' | null> {
  const url = evidence.remoteUrl?.replace(/^ssh\+git:\/\//iu, 'ssh://')
  if (!url || isLocalFilesystemRemote(url) || /^[^:/]+::/u.test(url)) {
    return 'unknown'
  }
  // Git can omit the user in an scp-style `To` line.
  const remote = userlessScpHost(url) ? `git@${url}` : url
  const identity = parseGitHubRemoteIdentity(remote)
  if (!identity) {
    return 'unknown'
  }
  const alias = gitHubSshConfigHostAlias(remote)
  if (!alias) {
    return identity
  }
  // Match User can change HostName. Only pass a user Git actually printed.
  const login = /^(?:(?:git\+)?ssh:\/\/)?([^@:/\s]+)@/iu.exec(url)?.[1]
  const user = login && url.includes('://') ? decodeURIComponentOrOriginal(login) : login
  const target = user ? `${user}@${alias}` : alias
  const context = {
    repoPath: workspace.checkoutPath,
    connectionId: workspace.connectionId,
    wslDistro: workspace.wslDistro
  }
  const cached = await resolveSshConfigHostname(target, context)
  // Only a remapped Enterprise destination relies on a lookup at least as new as the push.
  const mapped = effectiveGitHubRemoteHost(identity.host, cached.hostname)
  const { hostname, port } =
    mapped === identity.host || mapped === 'github.com'
      ? cached
      : await resolveSshConfigHostname(target, context, row.finishedAt)
  if (!hostname) {
    return null
  }
  const host = effectiveGitHubRemoteHost(identity.host, hostname)
  if (host === 'github.com') {
    return { ...identity, host }
  }
  const remapped = host !== identity.host
  if (!remapped && !host.includes('.')) {
    return 'unknown'
  }
  if (remapped && (row.finishedAt < performance.timeOrigin || row.verifyDeadlineAt <= Date.now())) {
    return 'unknown'
  }
  return {
    ...identity,
    host,
    ssh: {
      alias: identity.host,
      port: sshUrlPort(url) ?? port ?? 22,
      configPort: port ?? 22,
      retry: remapped && row.attempts > 0
    }
  }
}

// An Enterprise installation can advertise separate SSH and web endpoints.
export function pushRemoteForHead(
  remote: PushRemote | null,
  sha: string | null,
  pr: PRInfo
): PushRemote | null {
  if (!remote?.ssh) {
    return remote
  }
  const { alias, port, configPort, retry } = remote.ssh
  const url = observedHeadSshUrl(pr)
  const authority = pr.headRepo?.host
  const api = authority?.toLowerCase().replace(/:\d+$/u, '')
  const clone = url && remoteUrlUsesSshTransport(url) && parseGitHubRemoteIdentity(url)
  // A literal Enterprise hostname may route through a local HostName setting.
  const literal = alias.includes('.') && api === alias && clone && clone.host === alias
  const pushedHead = sha && pr.headSha?.startsWith(sha)
  if (alias !== remote.host && (retry || !literal) && !pushedHead) {
    return null
  }
  if (!url) {
    return retry ? null : remote
  }
  if (!clone || !authority || (api !== remote.host && api !== alias)) {
    return null
  }
  // An scp-style URL omits the port. A direct push can also use a forwarded port.
  const direct = literal && authority === remote.host && alias === remote.host
  const clonePort = sshUrlPort(url) ?? (direct ? port : clone.host === alias ? configPort : 22)
  if (
    (!literal && clone.host !== remote.host) ||
    clonePort !== port ||
    clone.owner.toLowerCase() !== remote.owner.toLowerCase() ||
    clone.repo.toLowerCase() !== remote.repo.toLowerCase()
  ) {
    return null
  }
  return { ...remote, host: authority }
}
