import { isIP } from 'node:net'
import { toSshExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import {
  getRegisteredSshState,
  listRegisteredSshTargets
} from '../../ssh/targets/ssh-target-registry'
import { isRuntimeOwnedSshTarget } from '../../ssh/targets/ssh-target-runtime-ownership'
import type { PluginListedHost } from '../workers/host-api/plugin-chat-services'

/** The host's name, unless it is its username, or is or contains an address: Orca fills a blank name with
 *  `user@host:port`, and an imported ssh_config alias is often the real hostname. */
export function pluginSshHostName(
  target: Pick<SshTarget, 'id' | 'label' | 'host' | 'jumpHost' | 'username'>
): string {
  const label = target.label.trim()
  const lower = label.toLowerCase()
  // A jump host is a list of `[ssh://][user@]host[:port]`.
  const jumps = (target.jumpHost ?? '')
    .split(',')
    .map((hop) => hop.replace(/^\s*(ssh:\/\/)?([^@]*@)?/i, '').replace(/:\d+\s*$/, ''))
  const addresses = [target.host, ...jumps].flatMap((address) =>
    address.trim() ? [address.trim().toLowerCase()] : []
  )
  const revealing =
    !label ||
    label.includes('@') ||
    lower === target.username.trim().toLowerCase() ||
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
