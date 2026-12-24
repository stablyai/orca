import { RELAY_INSTALL_LOCK_NAME } from '../../../shared/remote-runtime/relay/relay-install-lock-name'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { isSshCommandExitError } from '../../ssh/remote-exec/remote-exec-command'
import {
  joinRemotePath,
  remoteDirname,
  type RemoteHostPlatform
} from '../../ssh/remote-host/ssh-remote-platform'
import { ORCAD_INSTALL_MODEL, remoteInstallVersionDirRegex } from './remote-install-model'
import { posixWriteBootIdentity } from './remote-install-lock-boot-identity'
import { openPosixLockDescriptor } from './posix-lock-descriptor'
import type { InstallLockOwnerFile } from './remote-install-lock-commands'
import { ORCAD_FENCE_OWNER_FILENAME } from '../activation/orcad-activation-fence-scope'

export const LOCAL_INSTALL_OWNER_PREFIX = 'local-install-'
export const LOCAL_INSTALL_GATE_FILENAME = '.local-install-fence'
const LOCAL_INSTALL_GATE_ERROR = 76
const LOCAL_INSTALL_GATE_BUSY = 77
type GateWait = boolean | 'publication'

function localInstallLockFailure(message: string): string {
  return `printf '%s\\n' ${quotePosixShell(message)} >&2; exit ${LOCAL_INSTALL_GATE_ERROR}`
}

export function isLocalInstallOwner(
  owner: InstallLockOwnerFile | undefined
): owner is InstallLockOwnerFile {
  return owner?.token.startsWith(LOCAL_INSTALL_OWNER_PREFIX) === true
}

export function isLocalInstallGateError(error: unknown): boolean {
  return isSshCommandExitError(error) && error.exitCode === LOCAL_INSTALL_GATE_ERROR
}

export function localInstallGateFile(host: RemoteHostPlatform, slot: string): string {
  return quotePosixShell(
    joinRemotePath(host, remoteDirname(slot, host), LOCAL_INSTALL_GATE_FILENAME)
  )
}

export function lockLocalInstallGate(
  gate: string,
  onBusy = `echo "The local server staging gate is busy." >&2; exit ${LOCAL_INSTALL_GATE_BUSY}`,
  wait: GateWait = false
): string {
  const fail = `echo "Could not lock the local server staging gate on the install filesystem." >&2; exit ${LOCAL_INSTALL_GATE_ERROR}`
  // NFS needs write access even when the lock itself changes no bytes.
  return `${openPosixLockDescriptor(8, '<>', gate)} || { ${fail}; }; ${lockLocalInstallDescriptor(8, fail, onBusy, wait)}`
}

export function lockLocalInstallDescriptor(
  fd: number,
  fail: string,
  onBusy: string,
  wait: GateWait
): string {
  // Fenced commands share the transport's 30-second command budget and remain cancellable.
  const retry = wait === 'publication' ? { attempts: 30, delay: 1 } : { attempts: 4, delay: 0.25 }
  return [
    'gate_tries=0; while :; do',
    `gate_error=$(flock -xn ${fd} 2>&1) && break; gate_status=$?;`,
    `if [ "$gate_status" -ne 1 ] || [ -n "$gate_error" ]; then ${fail}; fi;`,
    ...(wait
      ? [
          'gate_tries=$((gate_tries + 1));',
          `[ "$gate_tries" -ge ${retry.attempts} ] || { sleep ${retry.delay}; continue; };`
        ]
      : []),
    `${onBusy}; done;`
  ].join(' ')
}

export function localInstallGateStatement(
  host: RemoteHostPlatform,
  lock: string,
  onBusy: string,
  { required = false, afterLock = '', wait = false } = {}
): string {
  if (host.os === 'win32' || !lock.endsWith(`/${RELAY_INSTALL_LOCK_NAME}`)) {
    return ''
  }
  const slot = remoteDirname(lock, host)
  if (!remoteInstallVersionDirRegex(ORCAD_INSTALL_MODEL).test(slot.split('/').at(-1) ?? '')) {
    return ''
  }
  const gate = localInstallGateFile(host, slot)
  const acquire = lockLocalInstallGate(gate, onBusy, wait)
  if (required) {
    return `if [ -f ${gate} ]; then ${acquire} ${afterLock} fi;`
  }
  const owner = quotePosixShell(joinRemotePath(host, lock, ORCAD_FENCE_OWNER_FILENAME))
  // A leftover gate alone does not opt a shared home in. Without flock, leave a local owner alone.
  return [
    `if [ -f ${gate} ] && [ -f ${owner} ]; then`,
    `case "$(head -c 128 ${owner} 2>/dev/null)" in ${LOCAL_INSTALL_OWNER_PREFIX}*)`,
    `command -v flock >/dev/null 2>&1 || { ${onBusy}; };`,
    acquire,
    afterLock,
    ';; esac; fi;'
  ].join(' ')
}

export function posixLocalTakeoverEligibility(
  lockDir: string,
  owner: InstallLockOwnerFile,
  staleAfterSeconds: number
): string {
  const lock = quotePosixShell(lockDir)
  const record = quotePosixShell(`${lockDir}/${owner.fileName}`)
  const unverified = localInstallLockFailure(
    `Cannot verify the owner of stale Orca install lock ${lockDir}. Confirm the installer has stopped before clearing the lock.`
  )
  // An ownerless legacy lock can still belong to a direct writer.
  return [
    `[ "$local_gate_held" = 1 ] || { ${localInstallLockFailure('The local server staging gate is missing.')}; };`,
    `if [ -f ${record} ] && [ ! -L ${record} ]; then local_owner=$(head -c 128 ${record} 2>/dev/null) || local_owner=; else local_owner=; fi;`,
    `case "$local_owner" in ${LOCAL_INSTALL_OWNER_PREFIX}*) ;; '')`,
    `if { [ -e ${lock} ] || [ -L ${lock} ]; } && { [ -z "$lock_key" ] || [ "$age" -gt ${staleAfterSeconds} ]; }; then ${unverified}; fi;`,
    'echo BUSY; exit 0;; *) echo BUSY; exit 0;; esac;'
  ].join(' ')
}

export function posixPublishLocalLock(lockDir: string, owner: InstallLockOwnerFile): string {
  const lock = quotePosixShell(lockDir)
  const pendingDir = `${lockDir}.pending`
  const pending = quotePosixShell(pendingDir)
  const record = quotePosixShell(`${pendingDir}/${owner.fileName}`)
  const fail = localInstallLockFailure(
    `Could not publish the owner of Orca install lock ${lockDir}.`
  )
  return [
    `[ "$local_gate_held" = 1 ] || { ${fail}; };`,
    `if [ -e ${lock} ] || [ -L ${lock} ]; then echo BUSY; exit 0; fi;`,
    `rm -rf -- ${pending} && mkdir -m 700 -- ${pending} || { ${fail}; };`,
    posixWriteBootIdentity(pendingDir, 'current_boot_id'),
    `printf %s ${quotePosixShell(owner.token)} > ${record} || { rm -rf -- ${pending}; ${fail}; };`,
    `if mv -nT -- ${pending} ${lock} && [ ! -e ${pending} ]; then :;`,
    `else rm -rf -- ${pending}; if [ -e ${lock} ] || [ -L ${lock} ]; then echo BUSY; exit 0; fi; ${fail}; fi;`
  ].join(' ')
}
