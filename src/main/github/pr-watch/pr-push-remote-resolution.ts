import { isLocalFilesystemRemote } from '#shared/git/remotes/git-remote-identity'
import {
  effectiveGitHubRemoteHost,
  gitHubSshConfigHostAlias,
  parseGitHubRemoteIdentity,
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
  const url = evidence.remoteUrl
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
  // A cached HostName from before the push might belong to a previous destination.
  const { hostname } = await resolveSshConfigHostname(
    alias,
    {
      repoPath: workspace.checkoutPath,
      connectionId: workspace.connectionId,
      wslDistro: workspace.wslDistro
    },
    row.finishedAt
  )
  if (!hostname) {
    return null
  }
  const host = effectiveGitHubRemoteHost(identity.host, hostname)
  if (host === identity.host) {
    return host.includes('.') ? identity : 'unknown'
  }
  // Replaying an unverified alias after a restart can credit a different enterprise installation.
  if (
    host !== 'github.com' &&
    (row.finishedAt < performance.timeOrigin ||
      row.attempts > 0 ||
      row.verifyDeadlineAt <= Date.now())
  ) {
    return 'unknown'
  }
  return { ...identity, host }
}
