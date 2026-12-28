import type { AnyAuthMethod, AuthenticationType, ConnectConfig, NextAuthHandler } from 'ssh2'
import { resolveSshConfigHomePath } from '../config/ssh-config-path-expansion'
import {
  canUnlockPrivateKey,
  findLockedPrivateKeyPath,
  type PrivateKeyFile
} from './ssh-auth-resolution'
import { observeAgentSigning, type AgentSignObserver } from './ssh-agent-sign-observer'

const passphraseKeyPaths = new WeakMap<ConnectConfig, string>()
const keysByConfig = new WeakMap<ConnectConfig, PrivateKeyFile[]>()
const triedKeyPathsByConfig = new WeakMap<ConnectConfig, ReadonlySet<string>>()
const rejectedKeyPathsByConfig = new WeakMap<ConnectConfig, Set<string>>()
const pendingKeyPathByConfig = new WeakMap<ConnectConfig, string>()
const partialSuccessByConfig = new WeakSet<ConnectConfig>()
const deferredKeyboardInteractive = new WeakSet<ConnectConfig>()
const offeredKeyboardInteractive = new WeakSet<ConnectConfig>()
const passwordListedByHost = new WeakSet<ConnectConfig>()
const passwordRefusedByHost = new WeakSet<ConnectConfig>()
const agentSignObservers = new WeakMap<ConnectConfig, AgentSignObserver>()
const firstMethodsListedByHost = new WeakMap<ConnectConfig, readonly string[]>()
const lastMethodsListedByHost = new WeakMap<ConnectConfig, readonly string[]>()

// Bounds an `AuthenticationMethods a,b,c` ladder so a host that keeps replying
// "partial success" cannot keep the client prompting forever.
const MAX_PARTIAL_SUCCESS_STAGES = 4

type QueuedAttempt = {
  method: AuthenticationType | AnyAuthMethod
  keyFile?: PrivateKeyFile
}

function authMethodName(attempt: AuthenticationType | AnyAuthMethod): AuthenticationType {
  const type = typeof attempt === 'string' ? attempt : attempt.type
  // Agent identities are signed as publickey; a server's method list never names 'agent'.
  return type === 'agent' ? 'publickey' : type
}

function buildAuthQueue(
  config: ConnectConfig,
  keys: PrivateKeyFile[],
  onAgentSign: AgentSignObserver
): QueuedAttempt[] {
  const username = config.username ?? ''
  const queue: QueuedAttempt[] = [{ method: { type: 'none', username } }]
  if (config.password != null) {
    queue.push({ method: { type: 'password', username, password: config.password } })
  }
  for (const key of keys) {
    queue.push({
      method: {
        type: 'publickey',
        username,
        key: key.contents,
        passphrase: config.passphrase
      },
      keyFile: key
    })
  }
  if (config.agent) {
    queue.push({
      method: {
        type: 'agent',
        username,
        agent: observeAgentSigning(config.agent, onAgentSign)
      }
    })
  }
  if (config.tryKeyboard) {
    queue.push({ method: 'keyboard-interactive' })
  }
  return queue
}

export function configurePrivateKeyAuthentication(
  config: ConnectConfig,
  keys: PrivateKeyFile[],
  passphraseKeyPath?: string,
  options: { deferKeyboardInteractive?: () => boolean } = {}
): void {
  const firstKey = keys[0]
  if (firstKey) {
    config.privateKey = firstKey.contents
    keysByConfig.set(config, keys)
    triedKeyPathsByConfig.set(
      config,
      new Set(keys.map((key) => resolveSshConfigHomePath(key.path)))
    )
    if (passphraseKeyPath) {
      passphraseKeyPaths.set(config, passphraseKeyPath)
    }
  }

  // Why this replaces ssh2's own handler for every target, not just multi-key ones: ssh2 walks one
  // flat method list exactly once, so keyboard-interactive can only ever be offered a single time.
  // An MFA host running `AuthenticationMethods keyboard-interactive,keyboard-interactive` (or any
  // ladder whose last stage is a second challenge) partial-succeeds the first stage and then finds
  // the list exhausted — reported to the user as "All configured authentication methods failed".
  let queue: QueuedAttempt[] = []
  let partialSuccessStagesLeft = MAX_PARTIAL_SUCCESS_STAGES
  let agentSigned = false
  let passwordSent = false
  const rejectedKeyPaths = new Set<string>()
  rejectedKeyPathsByConfig.set(config, rejectedKeyPaths)
  const onAgentSign: AgentSignObserver = (withdraw) => {
    agentSigned = true
    return agentSignObservers.get(config)?.(withdraw) ?? (() => {})
  }
  config.authHandler = (authsLeft, partialSuccess, next) => {
    const hostListsPassword = Array.isArray(authsLeft) && authsLeft.includes('password')
    if (hostListsPassword) {
      passwordListedByHost.add(config)
    }
    if (Array.isArray(authsLeft)) {
      lastMethodsListedByHost.set(config, authsLeft)
      if (!firstMethodsListedByHost.has(config)) {
        firstMethodsListedByHost.set(config, authsLeft)
      }
    }
    if (passwordSent && authsLeft != null && !partialSuccess) {
      passwordRefusedByHost.add(config)
    }
    const pendingKeyPath = pendingKeyPathByConfig.get(config)
    if (authsLeft == null) {
      pendingKeyPathByConfig.delete(config)
      agentSigned = false
      queue = buildAuthQueue(config, keys, onAgentSign)
      partialSuccessStagesLeft = MAX_PARTIAL_SUCCESS_STAGES
    } else if (partialSuccess) {
      partialSuccessByConfig.add(config)
      // This key satisfied a factor; never mark it rejected.
      pendingKeyPathByConfig.delete(config)
      if (partialSuccessStagesLeft > 0) {
        // A stage was accepted and the host now demands another method. Restart from a fresh queue
        // narrowed to what it still offers: re-offering keys it has stopped accepting is what
        // exhausts MaxAuthTries before the challenge is ever shown.
        partialSuccessStagesLeft -= 1
        const offered = Array.isArray(authsLeft) ? authsLeft : []
        queue = buildAuthQueue(config, keys, onAgentSign).filter((attempt) => {
          const method = authMethodName(attempt.method)
          return method !== 'none' && offered.includes(method)
        })
      }
    } else if (pendingKeyPath) {
      rejectedKeyPaths.add(pendingKeyPath)
      pendingKeyPathByConfig.delete(config)
    }
    let attempt = queue.shift()
    // Like OpenSSH, skip methods the host does not list, so no password is disclosed and no missing agent dialled.
    // ssh2 keeps a stale list after an agent sign, so still offer the challenge as a possible second factor.
    while (
      attempt &&
      Array.isArray(authsLeft) &&
      !authsLeft.includes(authMethodName(attempt.method)) &&
      !(agentSigned && attempt.method === 'keyboard-interactive')
    ) {
      attempt = queue.shift()
    }
    // Why: a deferring attempt must not show the host's password challenge before its deferred keys
    // are tried. A host that lists keyboard-interactive offers it as a first factor, so skip it while
    // publickey is listed too (otherwise the deferred key cannot help). After an agent sign the host
    // accepted an agent key, so the challenge is its second factor; ssh2 hides that partial success.
    if (
      attempt?.method === 'keyboard-interactive' &&
      !agentSigned &&
      partialSuccessStagesLeft === MAX_PARTIAL_SUCCESS_STAGES &&
      Array.isArray(authsLeft) &&
      authsLeft.includes('keyboard-interactive') &&
      authsLeft.includes('publickey') &&
      options.deferKeyboardInteractive?.()
    ) {
      deferredKeyboardInteractive.add(config)
      attempt = queue.shift()
    }
    if (attempt?.method === 'keyboard-interactive') {
      offeredKeyboardInteractive.add(config)
    }
    // Only record keys ssh2 can actually parse/send; locked encrypted keys are skipped locally by ssh2.
    if (attempt?.keyFile && canUnlockPrivateKey(attempt.keyFile.contents, config.passphrase)) {
      pendingKeyPathByConfig.set(config, resolveSshConfigHomePath(attempt.keyFile.path))
    } else {
      pendingKeyPathByConfig.delete(config)
    }
    passwordSent = attempt !== undefined && authMethodName(attempt.method) === 'password'
    next((attempt?.method ?? false) as Parameters<NextAuthHandler>[0])
  }
}

/** Watches the agent signatures made while dialling with this config. */
export function observeConfigAgentSigning(
  config: ConnectConfig,
  observer: AgentSignObserver
): void {
  agentSignObservers.set(config, observer)
}

/** True once this config's handler held the host's first-factor challenge back for a deferred key. */
export function didDeferKeyboardInteractive(config: ConnectConfig): boolean {
  return deferredKeyboardInteractive.has(config)
}

/** True once this config's handler sent keyboard-interactive to the host. */
export function didOfferKeyboardInteractive(config: ConnectConfig): boolean {
  return offeredKeyboardInteractive.has(config)
}

/** True once the host dialled with this config listed password among the methods it accepts. */
export function didHostListPassword(config: ConnectConfig): boolean {
  return passwordListedByHost.has(config)
}

/** True once the host refused the password dialled with this config; one accepted as a first factor is not refused. */
export function didHostRefusePassword(config: ConnectConfig): boolean {
  return passwordRefusedByHost.has(config)
}

/** True when the host still accepted keyboard-interactive at its last reply; an accepted challenge drops off the list. */
export function doesHostStillListKeyboardInteractive(config: ConnectConfig): boolean {
  return lastMethodsListedByHost.get(config)?.includes('keyboard-interactive') ?? false
}

/** True once the host dialled with this config answered with a method list. */
export function didHostListAuthMethods(config: ConnectConfig): boolean {
  return lastMethodsListedByHost.has(config)
}

/** True when the host's last method list leaves password or keyboard-interactive open, or it never sent one. */
export function mayHostAcceptPasswordOrChallenge(config: ConnectConfig): boolean {
  const methods = lastMethodsListedByHost.get(config)
  return !methods || methods.includes('password') || methods.includes('keyboard-interactive')
}

/** True once the host dialled with this config answered that it accepts nothing but Kerberos. */
export function didHostListOnlyGssapi(config: ConnectConfig): boolean {
  const methods = firstMethodsListedByHost.get(config) ?? []
  return methods.length > 0 && methods.every((method) => method.startsWith('gssapi-'))
}

/** True when the host offered publickey at first reply (including MFA hosts whose second stage drops it), or never sent a list. */
export function didHostListPublicKey(config: ConnectConfig): boolean {
  const methods = firstMethodsListedByHost.get(config)
  return !methods || methods.includes('publickey')
}

/** True when the host's last method list still accepts publickey, or it never sent one. */
export function doesHostStillListPublicKey(config: ConnectConfig): boolean {
  const methods = lastMethodsListedByHost.get(config)
  return !methods || methods.includes('publickey')
}

/** True once a first authentication factor succeeded on this config. */
export function didHostPartiallySucceed(config: ConnectConfig): boolean {
  return partialSuccessByConfig.has(config)
}

/** Expanded paths of private keys actually sent and rejected on `config` (excludes accepted factor-1 keys and locked keys skipped locally). */
export function getRejectedPrivateKeyPaths(config: ConnectConfig): ReadonlySet<string> | undefined {
  const rejected = rejectedKeyPathsByConfig.get(config)
  const pending = pendingKeyPathByConfig.get(config)
  if (!rejected?.size && !pending) {
    return undefined
  }
  const result = new Set(rejected)
  if (pending && !partialSuccessByConfig.has(config)) {
    result.add(pending)
  }
  return result.size > 0 ? result : undefined
}

/** Expanded paths of private keys attached to `config`, used only when `authHandler` never observed a method list. */
export function getTriedPrivateKeyPaths(config: ConnectConfig): ReadonlySet<string> | undefined {
  return triedKeyPathsByConfig.get(config)
}

/** First encrypted key on `config` that `config.passphrase` cannot unlock. */
export function getLockedPrivateKeyPath(config: ConnectConfig): string | undefined {
  const keys = keysByConfig.get(config)
  return keys ? findLockedPrivateKeyPath(keys, config.passphrase) : passphraseKeyPaths.get(config)
}

export function getPassphrasePrivateKeyPath(config: ConnectConfig): string | undefined {
  return passphraseKeyPaths.get(config)
}
