import { RELAY_INSTALL_LOCK_NAME } from '../../../shared/remote-runtime/relay/relay-install-lock-name'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import {
  joinRemotePath,
  remoteDirname,
  type RemoteHostPlatform
} from '../../ssh/remote-host/ssh-remote-platform'
import { ORCAD_INSTALL_MODEL, remoteInstallVersionDirRegex } from './remote-install-model'

export const LOCAL_INSTALL_OWNER_PREFIX = 'local-install-'

export function localInstallGateFile(host: RemoteHostPlatform, slot: string): string {
  return quotePosixShell(joinRemotePath(host, remoteDirname(slot, host), '.local-install-fence'))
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
  return `if [ -e ${gate} ]; then { command exec 8<${gate}; } && flock -x ${wait ? '' : '-n '}8 || { ${onBusy}; }; ${afterLock} fi;`
}
