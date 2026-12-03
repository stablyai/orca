import { RELAY_INSTALL_LOCK_NAME } from '../../../shared/remote-runtime/relay/relay-install-lock-name'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { isSshCommandExitError } from '../../ssh/remote-exec/remote-exec-command'
import {
  joinRemotePath,
  remoteDirname,
  type RemoteHostPlatform
} from '../../ssh/remote-host/ssh-remote-platform'
import { ORCAD_INSTALL_MODEL, remoteInstallVersionDirRegex } from './remote-install-model'

export const LOCAL_INSTALL_OWNER_PREFIX = 'local-install-'
export const LOCAL_INSTALL_GATE_FILENAME = '.local-install-fence'
const LOCAL_INSTALL_GATE_ERROR = 76
const LOCAL_INSTALL_GATE_BUSY = 77
type GateWait = boolean | 'publication'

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
  return `{ command exec 8<>${gate}; } 2>/dev/null || { ${fail}; }; ${lockLocalInstallDescriptor(8, fail, onBusy, wait)}`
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
  afterLock = '',
  wait = false
): string {
  if (host.os === 'win32' || !lock.endsWith(`/${RELAY_INSTALL_LOCK_NAME}`)) {
    return ''
  }
  const slot = remoteDirname(lock, host)
  if (!remoteInstallVersionDirRegex(ORCAD_INSTALL_MODEL).test(slot.split('/').at(-1) ?? '')) {
    return ''
  }
  const gate = localInstallGateFile(host, slot)
  // Opt in only when the local installer has created the stable gate for this store.
  return `if [ -e ${gate} ]; then ${lockLocalInstallGate(gate, onBusy, wait)} ${afterLock} fi;`
}
