import { isIP } from 'node:net'
import { toSshExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import {
  getRegisteredSshState,
  listRegisteredSshTargets
} from '../../ssh/targets/ssh-target-registry'
import { isRuntimeOwnedSshTarget } from '../../ssh/targets/ssh-target-runtime-ownership'
import type { PluginListedHost } from '../workers/host-api/plugin-chat-services'

/** Lowercase words with a space around each, so one name is found only as whole words of another. */
function words(text: string): string {
  return ` ${text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .join(' ')} `
}

/** The host's name, unless it contains a username or an address: Orca fills a blank name with
 *  `user@host:port`, and an imported ssh_config alias is often the real hostname. */
export function pluginSshHostName(
  target: Pick<SshTarget, 'id' | 'label' | 'host' | 'jumpHost' | 'username'>
): string {
  const label = target.label.trim()
  const lower = label.toLowerCase()
  // A jump host is a list of `[ssh://][user@]host[:port]`.
  const hops = (target.jumpHost ?? '').split(',').map((hop) => {
    const parts = hop
      .trim()
      .replace(/^ssh:\/\//i, '')
      .replace(/:\d+$/, '')
      .split('@')
    return { host: parts.at(-1) ?? '', user: parts.slice(0, -1).join('@') }
  })
  const users = [target.username, ...hops.map(({ user }) => user)].map(words)
  const addresses = [target.host, ...hops.map(({ host }) => host)].flatMap((address) =>
    address.trim() ? [address.trim().toLowerCase()] : []
  )
  const revealing =
    !label ||
    label.includes('@') ||
    users.some((user) => user.trim() !== '' && words(label).includes(user)) ||
    addresses.some((address) => lower.includes(address)) ||
    label.split(/[\s()[\],]+/).some((word) => isIP(word) !== 0 || /[^.\s]\.[^.\s]/.test(word))
  return revealing ? `SSH host ${target.id.slice(-4)}` : label
}

export function listPluginSshHosts(): PluginListedHost[] {
  return listRegisteredSshTargets()
    .filter((target) => !isRuntimeOwnedSshTarget(target))
    .map((target) => ({
      id: toSshExecutionHostId(target.id),
      name: pluginSshHostName(target),
      connected: getRegisteredSshState(target.id)?.status === 'connected'
    }))
}
