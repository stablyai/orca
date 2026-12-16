/**
 * `wsl --terminate` ends a distro instance but keeps the WSL VM's kernel, so its boot id. The next
 * instance runs in a new PID namespace, and a lock its predecessor left reads as "same boot, other
 * namespace", which elsewhere means "a holder this machine cannot see". On a WSL guest that holder is
 * provably gone when no process here is in its namespace: one instance's sessions share one
 * namespace, a namespace started inside this instance (a container) is a child whose processes show
 * in this /proc, and the distro's own disk serves one instance at a time.
 */
import { readdirSync, readlinkSync } from 'node:fs'
import process from 'node:process'
import { isWslGuestProcess } from '../../wsl/filesystem/wsl-guest-windows-drive-path'
import {
  isSameBootForeignLinuxPidNamespace,
  type OrcadPeerMachine
} from './orcad-lock-holder-locality'

export type OrcadEndedPidNamespaceHooks = {
  /** Test seam; production checks the WSL interop registration and WSL session env. */
  wslGuest?: () => boolean
  /** True if a process visible here is in `namespace`; null when /proc cannot answer. */
  pidNamespaceHasVisibleProcess?: (namespace: string) => boolean | null
}

/** Scans this namespace's /proc; processes another user owns are unreadable and cannot be our holder. */
export function linuxPidNamespaceHasVisibleProcess(
  namespace: string,
  procRoot = '/proc'
): boolean | null {
  let entries: string[]
  try {
    entries = readdirSync(procRoot)
  } catch {
    return null
  }
  let readAny = false
  for (const entry of entries) {
    if (!/^[0-9]+$/u.test(entry)) {
      continue
    }
    let link: string
    try {
      link = readlinkSync(`${procRoot}/${entry}/ns/pid`)
    } catch {
      continue
    }
    readAny = true
    const colon = link.indexOf(':')
    if ((colon === -1 ? link : link.slice(colon + 1)) === namespace) {
      return true
    }
  }
  // Not even our own link was readable: /proc cannot show namespaces here.
  return readAny ? false : null
}

/** Same machine and boot, another PID namespace no process here is in, on a WSL guest's local disk. */
export function orcadLockHolderPidNamespaceEnded(
  holder: OrcadPeerMachine,
  self: OrcadPeerMachine,
  dataRootIsOnLocalDisk: () => boolean,
  platform: NodeJS.Platform = process.platform,
  hooks: OrcadEndedPidNamespaceHooks = {}
): boolean {
  if (
    !holder.linuxPidNs ||
    !isSameBootForeignLinuxPidNamespace(holder, self, platform) ||
    (!!holder.machineIdentity &&
      !!self.machineIdentity &&
      holder.machineIdentity !== self.machineIdentity)
  ) {
    return false
  }
  if (!dataRootIsOnLocalDisk() || !(hooks.wslGuest ?? (() => isWslGuestProcess()))()) {
    return false
  }
  const visible = (hooks.pidNamespaceHasVisibleProcess ?? linuxPidNamespaceHasVisibleProcess)(
    holder.linuxPidNs
  )
  return visible === false
}
