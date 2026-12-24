import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import type { SshConnectionState, SshTarget } from '../../../../shared/remote-runtime/ssh/ssh-types'
import { shouldUseQuiboShell } from './quibo-shell-mode'

// These take Git over SSH and refuse a shell, so nothing can ever run there.
const GIT_HOSTS = new Set([
  'github.com',
  'ssh.github.com',
  'gitlab.com',
  'altssh.gitlab.com',
  'bitbucket.org',
  'altssh.bitbucket.org',
  'codeberg.org',
  'ssh.dev.azure.com',
  'vs-ssh.visualstudio.com'
])
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1'])
// The names Colima and Lima write themselves; any other loopback entry can be a tunnel to a server.
const CONTAINER_VM = /^(colima|lima)(-|$)/

type ConfigHost = Pick<SshTarget, 'id' | 'label' | 'host' | 'configHost' | 'source'>
type OnHost = { connectionId?: string | null }
type HostUse = {
  folderWorkspaces: readonly OnHost[]
  repos: readonly OnHost[]
  sshConnectionStates: ReadonlyMap<string, Pick<SshConnectionState, 'status'>>
}

function isInUse(id: string, { folderWorkspaces, repos, sshConnectionStates }: HostUse): boolean {
  const status = sshConnectionStates.get(id)?.status
  return (
    (status !== undefined && status !== 'disconnected') ||
    repos.some(({ connectionId }) => connectionId === id) ||
    folderWorkspaces.some(({ connectionId }) => connectionId === id)
  )
}

/** Entries of ~/.ssh/config that are not computers to work on, unless something works there. */
export function unusedConfigHosts(targets: readonly ConfigHost[], use: HostUse): Set<string> {
  return new Set(
    targets
      .filter(({ id, label, host, configHost, source }) => {
        const address = host.trim().toLowerCase()
        const isComputer =
          !GIT_HOSTS.has(address) &&
          !(LOOPBACK.has(address) && CONTAINER_VM.test(configHost ?? label))
        return source === 'ssh-config' && !isComputer && !isInUse(id, use)
      })
      .map(({ id }) => id)
  )
}

const without = <V>(map: Map<string, V>, ids: ReadonlySet<string>): Map<string, V> =>
  [...map.keys()].some((id) => ids.has(id)) ? new Map([...map].filter(([id]) => !ids.has(id))) : map

let installed = false
let known: SshTarget[] = []
let listing = false

async function list(): Promise<void> {
  if (listing) {
    return
  }
  listing = true
  const before = useAppStore.getState().sshTargetLabels
  try {
    known = await window.api.ssh.listTargets()
  } catch {
    // Every host stays listed until the next change tries again.
    return
  } finally {
    listing = false
  }
  // One added meanwhile may be missing from this answer, so it must not replace the newer list.
  if (useAppStore.getState().sshTargetLabels === before) {
    useAppStore.getState().setSshTargetsMetadata(known)
  }
  leaveOut()
}

function leaveOut(): void {
  const state = useAppStore.getState()
  // Until these are read, a host that has projects looks unused, and one left out counts as removed.
  if (!state.startupSessionHydrated || !state.sshTargetsHydrated || listing) {
    return
  }
  const { sshTargetLabels, sshTargetGenerations } = state
  const unused = unusedConfigHosts(known, state)
  const knownIds = new Set(known.map(({ id }) => id))
  if (
    [...sshTargetLabels.keys()].some((id) => !knownIds.has(id)) ||
    known.some(({ id }) => !unused.has(id) && !sshTargetLabels.has(id) && isInUse(id, state))
  ) {
    void list()
    return
  }
  const labels = without(sshTargetLabels, unused)
  const generations = without(sshTargetGenerations, unused)
  if (labels !== sshTargetLabels || generations !== sshTargetGenerations) {
    useAppStore.setState({ sshTargetLabels: labels, sshTargetGenerations: generations })
  }
}

/** Settings > SSH reads its own list, so every entry can still be seen and connected there. */
export function installUnusedSshConfigHostsHold(): void {
  if (installed || !shouldUseQuiboShell(false)) {
    return
  }
  installed = true
  subscribeAppStoreKeys(
    [
      'folderWorkspaces',
      'repos',
      'sshConnectionStates',
      'sshTargetLabels',
      'sshTargetsHydrated',
      'startupSessionHydrated'
    ],
    leaveOut
  )
  leaveOut()
}
