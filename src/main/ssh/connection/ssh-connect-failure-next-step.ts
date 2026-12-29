import { errorMessage } from '#shared/errors/error-message'
import { isHostKeyVerificationError } from '../host-keys/ssh-host-key-decision'
import { isAuthError, isPassphraseError } from './reconnect/ssh-reconnect-error-classification'
import { isSshSessionStartFailure } from './ssh-session-start-failure'

type FailureKind =
  | 'host-key'
  | 'auth'
  | 'passphrase'
  | 'refused'
  | 'host-name'
  | 'unreachable'
  | 'timeout'
  | 'proxy-command-missing'
  | 'proxy-closed'
  | 'closed-early'

const NEXT_STEPS: Record<FailureKind, string> = {
  'host-key':
    'SSH couldn’t confirm this host’s identity. Run ssh to this host in a terminal to see why and trust or update its key, then connect again.',
  auth: 'The host didn’t accept any sign-in Orca offered. Check the user name and the key, ssh-agent or password for this host, then connect again.',
  passphrase: 'Orca couldn’t unlock the SSH key. Check its passphrase, then connect again.',
  refused:
    'Nothing accepted the SSH connection at this address. Check the host name and port, and that sshd is running on the host.',
  'host-name': 'The host name couldn’t be looked up. Check the name and your network connection.',
  unreachable:
    'There’s no network route to the host. Check your network or VPN, then connect again.',
  timeout:
    'The connection didn’t finish in time. Check that the host is reachable from this computer (network, VPN, firewall), then connect again.',
  'proxy-command-missing':
    'A command this host’s ProxyCommand or jump host needs wasn’t found. Check that it is installed and on the PATH where it runs (this computer or the jump host), then connect again.',
  'proxy-closed':
    'The connection through this host’s ProxyCommand or jump host closed before sign-in finished. Check that the proxy or jump host is working and can reach this host, then connect again.',
  'closed-early':
    'The connection was accepted but closed before sign-in finished. Check the port, any proxy or jump host, and whether the host limits or blocks connections from this computer, then connect again.'
}

// A proxied peer has no address, hence UNKNOWN; negotiation and signature failures name it too, so match only closes.
const PROXY_CLOSED = /\bConnection (?:closed|reset) by UNKNOWN port 65535\b/
// Windows OpenSSH's own report that a ProxyCommand didn't start; "ssh_askpass: posix_spawnp:" is not about a proxy.
const PROXY_SPAWN_FAILED = /(?:^|stderr: )posix_spawnp: No such file or directory/m
// A bare "Connection closed by … port 22" is left out: it can also follow a refused sign-in.
const CLOSED_EARLY =
  /connection lost before handshake|econnreset|\b(?:kex|ssh)_exchange_identification: (?:read: )?connection (?:closed|reset)/
const SHELL_COMMAND_MISSING =
  /\bexec: [^:\n]+: not found|command not found|is not recognized as an internal or external command/

// SSH's own wording, raw or through system ssh, names the failure; match it, not exact codes alone.
function classify(error: Error): FailureKind | null {
  // Orca's own host-key refusals already name their exact fix.
  if (isHostKeyVerificationError(error) || /cancel/i.test(error.message)) {
    return null
  }
  if (/host key verification failed/i.test(error.message)) {
    return 'host-key'
  }
  if (isPassphraseError(error)) {
    return 'passphrase'
  }
  if (isAuthError(error)) {
    return 'auth'
  }
  const text = `${'code' in error ? String(error.code) : ''} ${error.message}`.toLowerCase()
  if (/econnrefused|connection refused/.test(text)) {
    return 'refused'
  }
  if (
    /enotfound|eai_again|could not resolve hostname|name or service not known|nodename nor servname/.test(
      text
    )
  ) {
    return 'host-name'
  }
  if (/ehostunreach|enetunreach|no route to host|network is unreachable/.test(text)) {
    return 'unreachable'
  }
  if (/etimedout|timed out/.test(text)) {
    return 'timeout'
  }
  // Last: a network reason the proxy printed is more specific.
  const proxyClosed = PROXY_CLOSED.test(error.message)
  if (
    PROXY_SPAWN_FAILED.test(error.message) ||
    (proxyClosed && SHELL_COMMAND_MISSING.test(error.message))
  ) {
    return 'proxy-command-missing'
  }
  if (proxyClosed) {
    return 'proxy-closed'
  }
  if (CLOSED_EARLY.test(text)) {
    return 'closed-early'
  }
  return null
}

/** SSH's reason, led by what to do about it when the failure is one users can act on. */
export function describeSshConnectFailure(error: Error): string {
  const kind = classify(error)
  return kind ? `${NEXT_STEPS[kind]} (${error.message})` : error.message
}

/** For a rejected connect, which can also fail after SSH was up; those keep their own words. */
export function describeRejectedSshConnect(error: unknown): string {
  return error instanceof Error && isSshSessionStartFailure(error)
    ? describeSshConnectFailure(error)
    : errorMessage(error)
}
