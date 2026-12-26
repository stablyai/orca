/**
 * `wsl --terminate` ends a distro instance but keeps the WSL VM's kernel and boot id; the restarted
 * instance runs in a new PID namespace, so the lock its predecessor left reads as "same boot,
 * another namespace". Elsewhere that means a holder this machine cannot see, and it still does.
 *
 * This judges such a lock dead only when every one of these checked conditions holds:
 * - this process is the WSL host orcad the launch guard started (ORCA_WSL_ORCAD_HOST=1 on a WSL
 *   guest), not a manual `orca serve` that may run nested in a sandbox;
 * - the lock and this process both record a machine identity, and they match;
 * - the data root is on local disk, and on the same device as `/` (the distro's own disk, not a
 *   `wsl --mount` disk another distro may share);
 * - this process is in the distro instance's top-level PID namespace: a WSL `/init` session process
 *   (SessionLeader or Relay) is visible in /proc and, like this process, sits at the /proc mount's
 *   own namespace level (one NSpid entry);
 * - every process this uid owns in /proc is placed outside the lock's namespace: by its namespace
 *   link, or, when that link is unreadable (ptrace denied, as for `systemd --user`), by a
 *   single NSpid entry in its world-readable status, which puts it in this /proc's own namespace,
 *   ours. Our own namespace must be among the links read. A namespace started below this one (a
 *   container) shows its processes here with more NSpid entries, so a live holder in one is still
 *   seen, or keeps the lock when its link cannot be read.
 * Anything this cannot read counts as "unknown" and keeps the lock.
 */
import { readdirSync, readFileSync, readlinkSync, statSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import {
  isWslGuestProcess,
  isWslHostOrcadProcess
} from '../../wsl/filesystem/wsl-guest-windows-drive-path'
import {
  isSameBootForeignLinuxPidNamespace,
  type OrcadPeerMachine
} from './orcad-lock-holder-locality'
import { isFileMissing } from '../../../shared/errors/errno-code'

export type OrcadEndedPidNamespaceHooks = {
  /** Test seam; production requires the guard-launched WSL host orcad (ORCA_WSL_ORCAD_HOST=1). */
  wslHostOrcad?: () => boolean
  /** Whether the data root is on the same device as `/`; absent, the rule never applies. */
  dataRootOnRootDevice?: () => boolean
  /** Test seam over `readLinuxPidNamespaceView`. */
  pidNamespaceView?: (ownNamespace: string, namespace: string) => LinuxPidNamespaceView
}

/**
 * `ended`: the judge is in the distro's top-level namespace and no process here is in `namespace`.
 * `live`: a process here is in it. `unknown`: anything could not be read or shown.
 */
export type LinuxPidNamespaceView = 'ended' | 'live' | 'unknown'

const WSL_INIT_SESSION_COMM = /^(?:SessionLeader|Relay\(\d+\))$/u

/** One NSpid entry: the process is in the /proc mount's own namespace, not nested below it. */
function atProcNamespaceLevel(status: string): boolean {
  const line = /^NSpid:[ \t]*(.*)$/mu.exec(status)?.[1]?.trim()
  return line !== undefined && /^\d+$/u.test(line)
}

/** A process's status text; null when unreadable, undefined once the process is gone. */
function readProcStatus(dir: string): string | null | undefined {
  try {
    return readFileSync(`${dir}/status`, 'utf8')
  } catch (error) {
    return isFileMissing(error) ? undefined : null
  }
}

function readOrNull(read: () => string): string | null {
  try {
    return read()
  } catch {
    return null
  }
}

export function readLinuxPidNamespaceView(
  ownNamespace: string,
  namespace: string,
  procRoot = '/proc',
  uid: number | undefined = process.getuid?.()
): LinuxPidNamespaceView {
  const ownStatus = readProcStatus(`${procRoot}/self`)
  if (uid === undefined || !ownStatus || !atProcNamespaceLevel(ownStatus)) {
    return 'unknown'
  }
  let entries: string[]
  try {
    entries = readdirSync(procRoot)
  } catch {
    return 'unknown'
  }
  let sawInit = false
  let sawOwn = false
  for (const entry of entries) {
    if (!/^\d+$/u.test(entry)) {
      continue
    }
    const dir = `${procRoot}/${entry}`
    if (!sawInit) {
      const comm = readOrNull(() => readFileSync(`${dir}/comm`, 'utf8'))?.trim() ?? ''
      if (WSL_INIT_SESSION_COMM.test(comm)) {
        const argv0 = readOrNull(() => readFileSync(`${dir}/cmdline`, 'utf8'))?.split('\0')[0]
        const status = readProcStatus(dir)
        sawInit = argv0 === '/init' && !!status && atProcNamespaceLevel(status)
      }
    }
    let owner: number
    try {
      owner = statSync(dir).uid
    } catch {
      continue // Exited since the listing.
    }
    if (owner !== uid) {
      continue // Another user's process cannot hold this uid's lock.
    }
    let link: string
    try {
      link = readlinkSync(`${dir}/ns/pid`)
    } catch (error) {
      if (isFileMissing(error)) {
        continue
      }
      // Link unreadable (ptrace denied, e.g. `systemd --user`): its world-readable status places it.
      // One NSpid entry is this /proc's own namespace, ours, so not the lock's; nested or unreadable
      // may be.
      const status = readProcStatus(dir)
      if (status === undefined) {
        continue // Exited since the listing.
      }
      if (status === null || !atProcNamespaceLevel(status)) {
        return 'unknown'
      }
      continue
    }
    const linked = link.slice(link.indexOf(':') + 1)
    if (linked === namespace) {
      return 'live'
    }
    sawOwn ||= linked === ownNamespace
  }
  return sawInit && sawOwn ? 'ended' : 'unknown'
}

export function pathIsOnRootDevice(path: string): boolean {
  try {
    return statSync(path).dev === statSync('/').dev
  } catch {
    return false
  }
}

/** See the file comment for every condition; any one missing keeps the lock. */
export function orcadLockHolderPidNamespaceEnded(
  holder: OrcadPeerMachine,
  self: OrcadPeerMachine,
  dataRootIsOnLocalDisk: () => boolean,
  platform: NodeJS.Platform = process.platform,
  hooks: OrcadEndedPidNamespaceHooks = {}
): boolean {
  if (
    !holder.linuxPidNs ||
    !self.linuxPidNs ||
    !holder.machineIdentity ||
    holder.machineIdentity !== self.machineIdentity ||
    !isSameBootForeignLinuxPidNamespace(holder, self, platform)
  ) {
    return false
  }
  if (
    !(hooks.wslHostOrcad ?? (() => isWslHostOrcadProcess()))() ||
    !dataRootIsOnLocalDisk() ||
    !hooks.dataRootOnRootDevice?.()
  ) {
    return false
  }
  return (
    (hooks.pidNamespaceView ?? readLinuxPidNamespaceView)(self.linuxPidNs, holder.linuxPidNs) ===
    'ended'
  )
}

export type OrcadEndedNamespaceReclaimHooks = Pick<
  OrcadEndedPidNamespaceHooks,
  'dataRootOnRootDevice'
> & {
  /** Test seam; production judges with this process's platform. */
  platform?: NodeJS.Platform
  /** Test seam; production asks whether this is a WSL guest. */
  wslGuest?: () => boolean
  pidNamespaceView?: OrcadEndedPidNamespaceHooks['pidNamespaceView']
}

/** The app's WSL connection serves only `~/.orca`, so no other data root's lock is reclaimed by it. */
async function isAppManagedWslDataRoot(dataRoot: string): Promise<boolean> {
  try {
    return (await realpath(dataRoot)) === (await realpath(join(homedir(), '.orca')))
  } catch {
    return false
  }
}

/**
 * Why the reclaim tool keeps a same-boot lock from another PID namespace. A lock the next
 * guard-launched WSL host orcad would reclaim is reported as such, not as unverifiable. The tool never
 * runs as that orcad, so it asks only whether this is a WSL guest; every other condition is the same.
 */
export async function foreignNamespaceRefusal(
  holder: OrcadPeerMachine,
  self: OrcadPeerMachine,
  dataRoot: string,
  dataRootIsOnLocalDisk: () => boolean,
  hooks: OrcadEndedNamespaceReclaimHooks
): Promise<string> {
  const platform = hooks.platform ?? process.platform
  const ended = orcadLockHolderPidNamespaceEnded(holder, self, dataRootIsOnLocalDisk, platform, {
    wslHostOrcad: hooks.wslGuest ?? (() => isWslGuestProcess()),
    dataRootOnRootDevice: hooks.dataRootOnRootDevice ?? (() => pathIsOnRootDevice(dataRoot)),
    ...(hooks.pidNamespaceView ? { pidNamespaceView: hooks.pidNamespaceView } : {})
  })
  if (!ended) {
    return 'The lock belongs to another Linux PID namespace on the same boot, so its holder cannot be verified from here.'
  }
  const restarted = 'Its PID namespace ended on this boot (the WSL distro restarted).'
  return (await isAppManagedWslDataRoot(dataRoot))
    ? `${restarted} Orca reclaims it when the Orca app next connects to this distro as a WSL host. ` +
        'A hand-started `orca serve` or an SSH connection into this distro does not; for those, ' +
        'connect once from the Orca app, or delete the lock once you are sure nothing runs Orca ' +
        'for this profile.'
    : `${restarted} The Orca app uses only ~/.orca in this distro, so connecting from it does not ` +
        'clear this lock. Delete the lock once you are sure nothing runs Orca for this profile.'
}
