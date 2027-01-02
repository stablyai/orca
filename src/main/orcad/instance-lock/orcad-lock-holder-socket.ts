// A same-boot holder in another PID namespace (a container) is invisible in /proc, but shares this kernel.
import { lstat, readFile, readlink, statfs } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { ORCAD_LOCK_FILE_NAME } from './orcad-instance-lock'
import { parseOrcadInstanceLockRecord, type OrcadLockRecord } from './orcad-instance-lock-record'
import { readBoundedLockFileAsync } from './orcad-instance-lock-reclaim'
import {
  isSameBootForeignLinuxPidNamespace,
  type OrcadPeerMachine
} from './orcad-lock-holder-locality'
import { filesystemTypeIsLocalDisk } from './orcad-data-root-locality'
import { probeOrcadEndpoint, type OrcadEndpointProbe } from './orcad-endpoint-probe'
import { readRuntimeMetadataAsync } from '../../runtime/rpc/server/runtime-metadata'
import { RUNTIME_SOCKET_NAME_REGEX } from '../../runtime/rpc/server/runtime-rpc-socket-metadata'

/**
 * Whether the holder's own runtime socket proves it ended. Call only for a lock from this boot: within
 * one kernel a socket file on a local filesystem reaches its listener from any namespace, even a paused
 * one, and a clean close unlinks it. So a socket file left with no listener outlived its process.
 * Anything unread, relocated or not yet published proves nothing.
 */
export async function orcadLockHolderSocketIsDead(
  dataRoot: string,
  holder: OrcadLockRecord,
  probe: (endpoint: string) => Promise<OrcadEndpointProbe>
): Promise<boolean> {
  try {
    // Sandboxed or remote filesystems can show the file without reaching its listener.
    if (!filesystemTypeIsLocalDisk('linux', (await statfs(dataRoot)).type, () => null)) {
      return false
    }
    const metadata = await readRuntimeMetadataAsync(dataRoot)
    // Containers repeat PIDs, so an earlier run's record can name this holder's PID.
    if (
      metadata?.pid !== holder.pid ||
      !(metadata.startedAt >= Date.parse(holder.acquiredAt)) ||
      !Array.isArray(metadata.transports)
    ) {
      return false
    }
    const endpoint = metadata.transports.find(({ kind }) => kind === 'unix')?.endpoint
    if (!endpoint) {
      return false
    }
    const name = basename(endpoint)
    if (RUNTIME_SOCKET_NAME_REGEX.exec(name)?.[1] !== String(holder.pid)) {
      return false
    }
    // The volume may be mounted at another path here.
    const socket = join(dataRoot, name)
    // Stat last: a missing file also probes silent.
    return (await probe(socket)) === 'silent' && (await lstat(socket)).isSocket()
  } catch {
    return false
  }
}

/** Null off Linux, where no lock names a PID namespace. */
async function ownPidNamespace(): Promise<OrcadPeerMachine | null> {
  try {
    const bootId = (await readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim()
    return { bootId, linuxPidNs: (await readlink('/proc/self/ns/pid')).replace(/^pid:/u, '') }
  } catch {
    return null
  }
}

/** Nonce of a lock a killed container left on this boot, for a start to reclaim; null when unproven. */
export async function endedContainerLockNonce(
  dataRoot: string,
  ownNamespace = ownPidNamespace
): Promise<string | null> {
  const contents = await readBoundedLockFileAsync(join(dataRoot, ORCAD_LOCK_FILE_NAME))
  const holder = parseOrcadInstanceLockRecord(contents ?? '')
  const self = holder?.linuxPidNs ? await ownNamespace() : null
  return holder &&
    self?.linuxPidNs &&
    isSameBootForeignLinuxPidNamespace(holder, self) &&
    (await orcadLockHolderSocketIsDead(dataRoot, holder, probeOrcadEndpoint))
    ? holder.nonce
    : null
}
