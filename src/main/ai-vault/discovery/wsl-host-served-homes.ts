import { posix } from 'node:path'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import type { WslHostStatus } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import { wslDistroHolderKey } from '../../wsl/discovery/wsl-distro-holder-record'
import { getWslHostService } from '../../wsl/host-lifecycle/wsl-host-service-instance'
import { knownWslHostLinuxUser } from '../../wsl/orcad/wsl-orcad-host-user'

export type WslHostServedHomeDeps = {
  statuses: () => readonly Pick<WslHostStatus, 'distro' | 'state'>[]
  /** undefined runs as the distro's default user; null means the host records are not read yet. */
  hostLinuxUser: (distro: string) => string | undefined | null
}

const defaultDeps: WslHostServedHomeDeps = {
  statuses: () => getWslHostService()?.getStatuses() ?? [],
  hostLinuxUser: knownWslHostLinuxUser
}

/**
 * Drop WSL homes a connected WSL host already lists and indexes natively (#60825): reading the
 * same transcripts again over 9P from Windows duplicates rows and re-reads huge rollouts.
 */
export function withoutWslHostServedHomes(
  homes: readonly string[],
  deps: WslHostServedHomeDeps = defaultDeps
): string[] {
  const readyDistros = new Set(
    deps
      .statuses()
      .filter((status) => status.state === 'ready')
      .map((status) => wslDistroHolderKey(status.distro))
  )
  if (readyDistros.size === 0) {
    return [...homes]
  }
  return homes.filter((home) => !isServedHome(home, readyDistros, deps))
}

function isServedHome(
  home: string,
  readyDistros: ReadonlySet<string>,
  deps: WslHostServedHomeDeps
): boolean {
  const unc = parseWslUncPath(home)
  if (!unc || !readyDistros.has(wslDistroHolderKey(unc.distro))) {
    return false
  }
  const hostUser = deps.hostLinuxUser(unc.distro)
  // The host serves its pinned account; another account's home is only reachable over 9P.
  return hostUser === undefined || (hostUser !== null && posix.basename(unc.linuxPath) === hostUser)
}
