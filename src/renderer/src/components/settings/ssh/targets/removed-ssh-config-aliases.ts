import type { SshConfigHostListResult } from '../../../../../../shared/remote-runtime/ssh/ssh-types'

/** Hosts Restore brings back; not `complete` when an older host sent only a cut-off list. */
export function removedSshConfigAliases(result: SshConfigHostListResult): {
  aliases: string[]
  complete: boolean
} {
  if (result.removedAliases) {
    return { aliases: result.removedAliases, complete: true }
  }
  const known = result.hosts.filter((host) => host.previouslyRemoved)
  return { aliases: known.map((host) => host.alias), complete: !result.hasMore }
}
