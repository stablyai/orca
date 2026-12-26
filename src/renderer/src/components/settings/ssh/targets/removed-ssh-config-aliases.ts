import type { SshConfigHostListResult } from '../../../../../../shared/remote-runtime/ssh/ssh-types'

/** Hosts Restore brings back; null when an older host sent only a cut-off list. */
export function removedSshConfigAliases(result: SshConfigHostListResult): string[] | null {
  if (result.removedAliases) {
    return result.removedAliases
  }
  return result.hasMore
    ? null
    : result.hosts.filter((host) => host.previouslyRemoved).map((host) => host.alias)
}
