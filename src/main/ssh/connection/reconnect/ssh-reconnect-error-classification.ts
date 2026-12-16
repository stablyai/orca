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

function sshErrorLevel(err: Error): unknown {
  return 'level' in err ? err.level : undefined
}

const PERMISSION_DENIED_PREFIX = 'permission denied ('

const PERMISSION_DENIED_AUTH_METHODS = [
  'publickey',
  'password',
  'keyboard-interactive',
  'gssapi',
  'hostbased'
] as const

// Scans linearly: err.message can carry server-controlled probe stderr, which a backtracking regex stalls on.
function hasPermissionDeniedAuthMethod(msg: string): boolean {
  if (msg.includes('permission denied, please try again')) {
    return true
  }
  let searchFrom = 0
  while (searchFrom < msg.length) {
    const prefixStart = msg.indexOf(PERMISSION_DENIED_PREFIX, searchFrom)
    if (prefixStart === -1) {
      return false
    }
    const methodsStart = prefixStart + PERMISSION_DENIED_PREFIX.length
    const closeParen = msg.indexOf(')', methodsStart)
    if (closeParen === -1) {
      return false
    }
    const methods = msg.slice(methodsStart, closeParen)
    if (PERMISSION_DENIED_AUTH_METHODS.some((method) => methods.includes(method))) {
      return true
    }
    searchFrom = closeParen + 1
  }
  return false
}

export function isAuthError(err: Error): boolean {
  const msg = err.message.toLowerCase()
  return (
    msg.includes('all configured authentication methods failed') ||
    msg.includes('authentication failed') ||
    msg.includes('too many authentication failures') ||
    hasPermissionDeniedAuthMethod(msg) ||
    sshErrorLevel(err) === 'client-authentication'
  )
}

export function isAgentFallbackError(err: Error): boolean {
  return isAuthError(err) || sshErrorLevel(err) === 'agent'
}

export function isTransientError(err: Error): boolean {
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
  return false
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

export function isGssapiOnlyMethodList(methods: readonly string[]): boolean {
  return methods.length > 0 && methods.every((method) => method.startsWith('gssapi'))
}

// Scans linearly: the message carries server-controlled stderr, which a backtracking regex could stall on.
function terminalPermissionDeniedMethods(message: string): string[] | null {
  const text = message.trimEnd().toLowerCase()
  const listEnd = text.endsWith(').') ? text.length - 2 : text.endsWith(')') ? text.length - 1 : -1
  const prefixStart = text.lastIndexOf(PERMISSION_DENIED_PREFIX)
  if (listEnd === -1 || prefixStart === -1) {
    return null
  }
  let separator = prefixStart - 1
  while (separator >= 0 && (text[separator] === ' ' || text[separator] === '\t')) {
    separator -= 1
  }
  if (
    separator >= 0 &&
    text[separator] !== '\n' &&
    text[separator] !== '\r' &&
    text[separator] !== ':'
  ) {
    return null
  }
  const methodList = text.slice(prefixStart + PERMISSION_DENIED_PREFIX.length, listEnd)
  return methodList.length > 0 && !methodList.includes(')') ? methodList.split(',') : null
}

export function isGssapiOnlyPermissionDenied(err: unknown): boolean {
  if (!(err instanceof Error)) {
    return false
  }
  const methods = terminalPermissionDeniedMethods(err.message)
  return methods !== null && isGssapiOnlyMethodList(methods)
}

export function isGssapiAuthError(err: unknown): boolean {
  if (!(err instanceof Error)) {
    return false
  }
  return isGssapiOnlyPermissionDenied(err) || ('gssapiOnly' in err && err.gssapiOnly === true)
}

export function isGssapiDisabledAuthError(err: unknown): boolean {
  return err instanceof Error && 'gssapiDisabled' in err && err.gssapiDisabled === true
}

export function tagGssapiAuthError(err: Error, options?: { gssapiDisabled?: boolean }): Error {
  return Object.assign(err, {
    level: 'client-authentication',
    gssapiOnly: true,
    ...(options?.gssapiDisabled ? { gssapiDisabled: true } : {})
  })
}

// ssh2 lacks GSSAPI; use system SSH for config-enabled Kerberos only after auth-shaped failures, preserving network retry semantics.
export function isGssapiSystemSshFallbackCandidate(
  err: Error,
  target: Pick<SshTarget, 'gssapiAuthentication'>,
  resolved: Pick<SshResolvedConfig, 'gssapiAuthentication'> | null,
  options?: { alreadyTriedProactiveGssapi?: boolean }
): boolean {
  // Explicit per-host GSSAPI or an earlier proactive probe already tried system SSH; repeating cannot help.
  if (target.gssapiAuthentication === true || options?.alreadyTriedProactiveGssapi === true) {
    return false
  }
  return (isAuthError(err) || isPassphraseError(err)) && resolved?.gssapiAuthentication === true
}

const DEFINITE_HOST_FAILURE_CODES = new Set(['EHOSTUNREACH', 'ENETUNREACH', 'EAI_AGAIN'])

const OPENSSH_HOST_CONNECT_FAILURE =
  /\bconnect to host .+? port \d+: (?:connection (?:timed out|refused|reset(?: by peer)?)|operation timed out)\b/i

const EMPTY_SYSTEM_SSH_PROBE_EXIT_255 = /^system ssh probe failed \(exit 255\)\.$/

/** Keep broad network recovery in the bounded ladder: widening initial retries multiplies timeouts/key touches. Authentication remains permanent on both paths. */
export function isTransientReconnectError(err: Error): boolean {
  // Typed host-key denial stays final regardless of network-like reason text.
  if (isHostKeyVerificationError(err)) {
    return false
  }
  if (isAuthError(err) || isPassphraseError(err)) {
    return false
  }
  // ssh2's ENOTFOUND is OpenSSH's "could not resolve hostname": a known host's DNS is not back yet.
  if (isTransientError(err) || ('code' in err && err.code === 'ENOTFOUND')) {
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
