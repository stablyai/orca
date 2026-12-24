import type { SshTarget } from '../../../../shared/remote-runtime/ssh/ssh-types'
import type { SshResolvedConfig } from '../../config/ssh-g-config-resolution'
import { isHostKeyVerificationError } from '../../host-keys/ssh-host-key-decision'
import {
  SSH2_STARTUP_TIMEOUT_MESSAGE,
  SSH_DEFINITE_HOST_FAILURE_FRAGMENTS,
  SSH_NETWORK_LIKE_FAILURE_FRAGMENTS,
  SSH_TRANSIENT_ERRNO_CODES
} from '../../../../shared/remote-runtime/ssh/ssh-network-failure-vocabulary'

export function isPassphraseError(err: Error): boolean {
  const msg = err.message.toLowerCase()
  return msg.includes('passphrase') || msg.includes('encrypted key') || msg.includes('bad decrypt')
}

// A forwarding denial can end with the same close line. Retry only the standalone probe failure.
const CLOSED_PROXY_PROBE =
  'system ssh probe failed (exit 255). stderr: connection closed by unknown port 65535'

function isDeniedSystemSshForward(err: Error): boolean {
  const message = err.message.toLowerCase()
  return (
    message.startsWith('system ssh probe failed (exit 255). stderr:') &&
    message.includes('open failed: administratively prohibited')
  )
}

function sshErrorLevel(err: Error): unknown {
  return 'level' in err ? err.level : undefined
}

export function isAuthError(err: Error): boolean {
  const msg = err.message.toLowerCase()
  return (
    msg.includes('all configured authentication methods failed') ||
    msg.includes('authentication failed') ||
    msg.includes('too many authentication failures') ||
    msg.includes('fido_err_pin') ||
    msg.includes('cannot sign with security key') ||
    msg.includes('user verification required') ||
    /key type sk-\S+ not supported/.test(msg) ||
    /permission denied(?:, please try again\.?| \([^)]*(?:publickey|password|keyboard-interactive|gssapi|hostbased)[^)]*\))/.test(
      msg
    ) ||
    sshErrorLevel(err) === 'client-authentication'
  )
}

export function isAgentFallbackError(err: Error): boolean {
  return isAuthError(err) || sshErrorLevel(err) === 'agent'
}

export function isTransientError(err: Error): boolean {
  if (isDeniedSystemSshForward(err)) {
    return false
  }
  if (sshErrorLevel(err) === 'client-timeout' || err.message === SSH2_STARTUP_TIMEOUT_MESSAGE) {
    return true
  }
  const code = 'code' in err && typeof err.code === 'string' ? err.code : undefined
  if (code && SSH_TRANSIENT_ERRNO_CODES.has(code)) {
    return true
  }
  if (err.message.includes('ETIMEDOUT')) {
    return true
  }
  if (err.message.includes('ECONNREFUSED')) {
    return true
  }
  if (err.message.includes('ECONNRESET')) {
    return true
  }
  return err.message.toLowerCase() === CLOSED_PROXY_PROBE
}

const SYSTEM_SSH_FALLBACK_ERROR_CODES = new Set(['EHOSTUNREACH', 'ENETUNREACH'])

export function isSystemSshFallbackError(err: Error): boolean {
  const code = 'code' in err && typeof err.code === 'string' ? err.code : undefined
  if (code && SYSTEM_SSH_FALLBACK_ERROR_CODES.has(code)) {
    return true
  }
  return err.message.includes('EHOSTUNREACH') || err.message.includes('ENETUNREACH')
}

/** ssh2 supports fewer algorithms than OpenSSH (no host certificates, for one), so no shared algorithm is a client gap. */
export function isSsh2AlgorithmNegotiationError(err: Error): boolean {
  return err.message.startsWith('Handshake failed: no matching ')
}

// ssh2 lacks GSSAPI; use system SSH for config-enabled Kerberos only after auth-shaped failures, preserving network retry semantics.
export function isGssapiSystemSshFallbackCandidate(
  err: Error,
  target: Pick<SshTarget, 'gssapiAuthentication'>,
  resolved: Pick<SshResolvedConfig, 'gssapiAuthentication'> | null
): boolean {
  // Explicit per-host GSSAPI already tried system SSH; repeating cannot help.
  if (target.gssapiAuthentication === true) {
    return false
  }
  return (isAuthError(err) || isPassphraseError(err)) && resolved?.gssapiAuthentication === true
}

const DEFINITE_HOST_FAILURE_CODES = new Set(['EHOSTUNREACH', 'ENETUNREACH', 'EAI_AGAIN'])

const OPENSSH_HOST_CONNECT_FAILURE =
  /\bconnect to host .+? port \d+: (?:connection (?:timed out|refused|reset(?: by peer)?)|operation timed out)\b/i

const EMPTY_SYSTEM_SSH_PROBE_EXIT_255 = /^system ssh probe failed \(exit 255\)\.$/

// ssh2 reports errnos where OpenSSH prints "could not resolve hostname", "network is down" or "host is down".
const RECONNECT_ONLY_ERRNO_CODES = new Set(['ENOTFOUND', 'ENETDOWN', 'EHOSTDOWN'])

/** Keep broad network recovery in the bounded ladder: widening initial retries multiplies timeouts/key touches. Authentication remains permanent on both paths. */
export function isTransientReconnectError(err: Error): boolean {
  // Typed host-key denial stays final regardless of network-like reason text.
  if (isHostKeyVerificationError(err)) {
    return false
  }
  if (isAuthError(err) || isPassphraseError(err) || isDeniedSystemSshForward(err)) {
    return false
  }
  const code = 'code' in err ? err.code : undefined
  if (isTransientError(err) || (typeof code === 'string' && RECONNECT_ONLY_ERRNO_CODES.has(code))) {
    return true
  }
  const message = err.message.toLowerCase()
  return (
    EMPTY_SYSTEM_SSH_PROBE_EXIT_255.test(message) ||
    SSH_NETWORK_LIKE_FAILURE_FRAGMENTS.some((fragment) => message.includes(fragment))
  )
}

export function isDefiniteSystemSshHostFailure(err: unknown): boolean {
  if (!(err instanceof Error)) {
    return false
  }
  const code = (err as NodeJS.ErrnoException).code
  if (code && DEFINITE_HOST_FAILURE_CODES.has(code)) {
    return true
  }
  const message = err.message.toLowerCase()
  return (
    SSH_DEFINITE_HOST_FAILURE_FRAGMENTS.some((fragment) => message.includes(fragment)) ||
    OPENSSH_HOST_CONNECT_FAILURE.test(err.message)
  )
}
