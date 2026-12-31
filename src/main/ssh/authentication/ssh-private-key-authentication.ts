import type { AnyAuthMethod, AuthenticationType, ConnectConfig, NextAuthHandler } from 'ssh2'
import type { PrivateKeyFile } from './ssh-auth-resolution'
import { observeAgentSigning, type AgentSignObserver } from './ssh-agent-sign-observer'

const passphraseKeyPaths = new WeakMap<ConnectConfig, string>()
const acceptedFirstFactorKeysByConfig = new WeakMap<ConnectConfig, PrivateKeyFile[]>()
const deferredKeyboardInteractive = new WeakSet<ConnectConfig>()
const offeredKeyboardInteractive = new WeakSet<ConnectConfig>()
const passwordListedByHost = new WeakSet<ConnectConfig>()
const passwordRefusedByHost = new WeakSet<ConnectConfig>()
const firstFactorAcceptedByHost = new WeakSet<ConnectConfig>()
const agentSignObservers = new WeakMap<ConnectConfig, AgentSignObserver>()
const firstMethodsListedByHost = new WeakMap<ConnectConfig, readonly string[]>()
const lastMethodsListedByHost = new WeakMap<ConnectConfig, readonly string[]>()

// Bounds an `AuthenticationMethods a,b,c` ladder so a host that keeps replying
// "partial success" cannot keep the client prompting forever.
const MAX_PARTIAL_SUCCESS_STAGES = 4

function attemptPassword(
  attempt: AuthenticationType | AnyAuthMethod | undefined
): string | undefined {
  return typeof attempt === 'object' && attempt !== null && attempt.type === 'password'
    ? attempt.password
    : undefined
}

function attemptPrivateKey(
  attempt: AuthenticationType | AnyAuthMethod | undefined,
  keys: PrivateKeyFile[]
): PrivateKeyFile | undefined {
  return typeof attempt === 'object' && attempt !== null && attempt.type === 'publickey'
    ? keys.find((candidate) => candidate.contents === attempt.key)
    : undefined
}

function shouldDeferChallenge(
  attempt: AuthenticationType | AnyAuthMethod | undefined,
  agentSigned: boolean,
  partialSuccessStagesLeft: number,
  authsLeft: readonly string[] | null,
  deferKeyboardInteractive?: () => boolean
): boolean {
  return (
    attempt === 'keyboard-interactive' &&
    !agentSigned &&
    partialSuccessStagesLeft === MAX_PARTIAL_SUCCESS_STAGES &&
    Array.isArray(authsLeft) &&
    authsLeft.includes('keyboard-interactive') &&
    authsLeft.includes('publickey') &&
    Boolean(deferKeyboardInteractive?.())
  )
}

function authMethodName(attempt: AuthenticationType | AnyAuthMethod): AuthenticationType {
  const type = typeof attempt === 'string' ? attempt : attempt.type
  // Agent identities are signed as publickey; a server's method list never names 'agent'.
  return type === 'agent' ? 'publickey' : type
}

function recordAcceptedKey(
  config: ConnectConfig,
  key: PrivateKeyFile,
  acceptedOnSocket: Set<PrivateKeyFile>
): void {
  acceptedOnSocket.add(key)
  const accepted = acceptedFirstFactorKeysByConfig.get(config) ?? []
  if (!accepted.includes(key)) {
    accepted.push(key)
    acceptedFirstFactorKeysByConfig.set(config, accepted)
  }
}

function buildAuthQueue(
  config: ConnectConfig,
  keys: PrivateKeyFile[],
  onAgentSign: AgentSignObserver,
  offerAgent: boolean,
  refusedPasswords: ReadonlySet<string>,
  excludedKeys: ReadonlySet<PrivateKeyFile>
): (AuthenticationType | AnyAuthMethod)[] {
  const username = config.username ?? ''
  const queue: (AuthenticationType | AnyAuthMethod)[] = [{ type: 'none', username }]
  if (
    config.password != null &&
    (typeof config.password !== 'string' || !refusedPasswords.has(config.password))
  ) {
    queue.push({ type: 'password', username, password: config.password })
  }
  for (const key of keys) {
    if (!excludedKeys.has(key)) {
      queue.push({
        type: 'publickey',
        username,
        key: key.contents,
        passphrase: config.passphrase
      })
    }
  }
  if (config.agent && offerAgent) {
    queue.push({
      type: 'agent',
      username,
      agent: observeAgentSigning(config.agent, onAgentSign)
    })
  }
  if (config.tryKeyboard) {
    queue.push('keyboard-interactive')
  }
  return queue
}

export function configurePrivateKeyAuthentication(
  config: ConnectConfig,
  keys: PrivateKeyFile[],
  passphraseKeyPath?: string,
  options: {
    deferKeyboardInteractive?: () => boolean
    offerAgent?: boolean
    passwordAfterKey?: string
    onPasswordRefused?: () => void
  } = {}
): void {
  const { offerAgent = true } = options
  const firstKey = keys[0]
  if (firstKey) {
    config.privateKey = firstKey.contents
    if (passphraseKeyPath) {
      passphraseKeyPaths.set(config, passphraseKeyPath)
    }
  }

  // Why this replaces ssh2's own handler for every target, not just multi-key ones: ssh2 walks one
  // flat method list exactly once, so keyboard-interactive can only ever be offered a single time.
  // An MFA host running `AuthenticationMethods keyboard-interactive,keyboard-interactive` (or any
  // ladder whose last stage is a second challenge) partial-succeeds the first stage and then finds
  // the list exhausted — reported to the user as "All configured authentication methods failed".
  let queue: (AuthenticationType | AnyAuthMethod)[] = []
  let partialSuccessStagesLeft = MAX_PARTIAL_SUCCESS_STAGES
  let lastAuthsLeft: readonly string[] | null = null
  let agentSigned = false
  let passwordSent = false
  let lastSentPassword: string | undefined
  const refusedPasswords = new Set<string>()
  let keyOffered = false
  let lastOfferedKey: PrivateKeyFile | undefined
  const acceptedKeysOnSocket = new Set<PrivateKeyFile>()
  let passwordAfterKey = options.passwordAfterKey
  const onAgentSign: AgentSignObserver = (withdraw) => {
    agentSigned = true
    firstFactorAcceptedByHost.add(config)
    return agentSignObservers.get(config)?.(withdraw) ?? (() => {})
  }
  config.authHandler = (authsLeft, partialSuccess, next) => {
    // ssh2 passes a new methods array for each server USERAUTH_FAILURE, and reuses the same
    // reference (with unchanged partialSuccess) when it skips an unparseable key locally.
    const isNewServerResponse = authsLeft != null && authsLeft !== lastAuthsLeft
    lastAuthsLeft = authsLeft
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
    if (isNewServerResponse && partialSuccess) {
      firstFactorAcceptedByHost.add(config)
      if (keyOffered && lastOfferedKey) {
        recordAcceptedKey(config, lastOfferedKey, acceptedKeysOnSocket)
      }
    }
    if (isNewServerResponse && passwordSent && !partialSuccess) {
      passwordRefusedByHost.add(config)
      if (lastSentPassword !== undefined) {
        refusedPasswords.add(lastSentPassword)
      }
      options.onPasswordRefused?.()
    }
    if (authsLeft == null) {
      agentSigned = false
      acceptedKeysOnSocket.clear()
      acceptedFirstFactorKeysByConfig.delete(config)
      queue = buildAuthQueue(
        config,
        keys,
        onAgentSign,
        offerAgent,
        refusedPasswords,
        acceptedKeysOnSocket
      )
      partialSuccessStagesLeft = MAX_PARTIAL_SUCCESS_STAGES
    } else if (isNewServerResponse && partialSuccess && partialSuccessStagesLeft > 0) {
      // A stage was accepted and the host now demands another method. Restart from a fresh queue
      // narrowed to what it still offers: re-offering keys it has stopped accepting is what
      // exhausts MaxAuthTries before the challenge is ever shown.
      partialSuccessStagesLeft -= 1
      const offered = Array.isArray(authsLeft) ? authsLeft : []
      queue = buildAuthQueue(
        config,
        keys,
        onAgentSign,
        offerAgent,
        refusedPasswords,
        acceptedKeysOnSocket
      ).filter((attempt) => {
        const method = authMethodName(attempt)
        return method !== 'none' && offered.includes(method)
      })
      // A deferred key can complete MFA on this socket without replaying earlier keys.
      if (
        keyOffered &&
        hostListsPassword &&
        passwordAfterKey &&
        !refusedPasswords.has(passwordAfterKey)
      ) {
        queue.unshift({
          type: 'password',
          username: config.username ?? '',
          password: passwordAfterKey
        })
        passwordAfterKey = undefined
      }
    }
    let attempt = queue.shift()
    // Like OpenSSH, skip methods the host does not list, so no password is disclosed and no missing agent dialled.
    // ssh2 keeps a stale list after an agent sign, so still offer the challenge as a possible second factor.
    while (
      attempt &&
      Array.isArray(authsLeft) &&
      !authsLeft.includes(authMethodName(attempt)) &&
      !(agentSigned && attempt === 'keyboard-interactive')
    ) {
      attempt = queue.shift()
    }
    // Why: a deferring attempt must not show the host's password challenge before its deferred keys
    // are tried. A host that lists keyboard-interactive offers it as a first factor, so skip it while
    // publickey is listed too (otherwise the deferred key cannot help). After an agent sign the host
    // accepted an agent key, so the challenge is its second factor; ssh2 hides that partial success.
    if (
      shouldDeferChallenge(
        attempt,
        agentSigned,
        partialSuccessStagesLeft,
        authsLeft,
        options.deferKeyboardInteractive
      )
    ) {
      deferredKeyboardInteractive.add(config)
      attempt = queue.shift()
    }
    if (attempt === 'keyboard-interactive') {
      offeredKeyboardInteractive.add(config)
    }
    const method = attempt && authMethodName(attempt)
    passwordSent = method === 'password'
    lastSentPassword = attemptPassword(attempt)
    keyOffered = method === 'publickey'
    lastOfferedKey = attemptPrivateKey(attempt, keys)
    next((attempt ?? false) as Parameters<NextAuthHandler>[0])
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

/** True once the host accepted a key, password or challenge from this config as one of several factors. */
export function didHostAcceptFirstFactor(config: ConnectConfig): boolean {
  return firstFactorAcceptedByHost.has(config)
}

/** Direct private keys accepted by the host in stage order on this config. */
export function getAcceptedFirstFactorKeys(config: ConnectConfig): readonly PrivateKeyFile[] {
  return acceptedFirstFactorKeysByConfig.get(config) ?? []
}

/** True when the host still accepted public keys at its last reply. */
export function doesHostStillListPublicKey(config: ConnectConfig): boolean {
  return lastMethodsListedByHost.get(config)?.includes('publickey') ?? false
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

export function getPassphrasePrivateKeyPath(config: ConnectConfig): string | undefined {
  return passphraseKeyPaths.get(config)
}
