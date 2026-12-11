import type { AnyAuthMethod, AuthenticationType, ConnectConfig, NextAuthHandler } from 'ssh2'
import type { PrivateKeyFile } from './ssh-auth-resolution'
import { observeAgentSigning } from './ssh-agent-sign-observer'

const passphraseKeyPaths = new WeakMap<ConnectConfig, string>()
const advertisedAuthMethods = new WeakMap<ConnectConfig, readonly string[]>()
const deferredKeyboardInteractive = new WeakSet<ConnectConfig>()
const offeredKeyboardInteractive = new WeakSet<ConnectConfig>()

// Bounds an `AuthenticationMethods a,b,c` ladder so a host that keeps replying
// "partial success" cannot keep the client prompting forever.
const MAX_PARTIAL_SUCCESS_STAGES = 4

function authMethodName(attempt: AuthenticationType | AnyAuthMethod): AuthenticationType {
  const type = typeof attempt === 'string' ? attempt : attempt.type
  // Agent identities are signed as publickey; a server's method list never names 'agent'.
  return type === 'agent' ? 'publickey' : type
}

function buildAuthQueue(
  config: ConnectConfig,
  keys: PrivateKeyFile[],
  onAgentSign?: () => void
): (AuthenticationType | AnyAuthMethod)[] {
  const username = config.username ?? ''
  const queue: (AuthenticationType | AnyAuthMethod)[] = [{ type: 'none', username }]
  if (config.password != null) {
    queue.push({ type: 'password', username, password: config.password })
  }
  for (const key of keys) {
    queue.push({
      type: 'publickey',
      username,
      key: key.contents,
      passphrase: config.passphrase
    })
  }
  if (config.agent) {
    const agent = onAgentSign ? observeAgentSigning(config.agent, onAgentSign) : config.agent
    queue.push({ type: 'agent', username, agent })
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
  options: { deferKeyboardInteractive?: () => boolean } = {}
): void {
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
  let agentSigned = false
  const onAgentSign = options.deferKeyboardInteractive
    ? () => {
        agentSigned = true
      }
    : undefined
  config.authHandler = (authsLeft, partialSuccess, next) => {
    if (authsLeft == null) {
      agentSigned = false
      advertisedAuthMethods.delete(config)
      queue = buildAuthQueue(config, keys, onAgentSign)
      partialSuccessStagesLeft = MAX_PARTIAL_SUCCESS_STAGES
    } else {
      const offered = Array.isArray(authsLeft) ? authsLeft : []
      if (offered.length > 0) {
        advertisedAuthMethods.set(config, [...offered])
      }
      if (partialSuccess && partialSuccessStagesLeft > 0) {
        // A stage was accepted and the host now demands another method. Restart from a fresh queue
        // narrowed to what it still offers: re-offering keys it has stopped accepting is what
        // exhausts MaxAuthTries before the challenge is ever shown.
        partialSuccessStagesLeft -= 1
        queue = buildAuthQueue(config, keys, onAgentSign).filter((attempt) => {
          const method = authMethodName(attempt)
          return method !== 'none' && offered.includes(method)
        })
      } else if (!partialSuccess && offered.length > 0) {
        // Skip methods the host does not advertise, but keep password and keyboard-interactive after
        // agent auth as its second factor: ssh2 hides agent partialSuccess and leaves the pre-agent
        // method list in authsLeft.
        const keepAgentSecondFactor = Boolean(config.agent) && offered.includes('publickey')
        const advertisedAttempts = queue.filter((attempt) =>
          offered.includes(authMethodName(attempt))
        )
        const agentSecondFactors = keepAgentSecondFactor
          ? queue.filter((attempt) => {
              const method = authMethodName(attempt)
              return (
                !offered.includes(method) &&
                (method === 'password' || method === 'keyboard-interactive')
              )
            })
          : []
        queue = [...advertisedAttempts, ...agentSecondFactors]
      }
    }
    let attempt = queue.shift()
    // Why: a deferring attempt must not show the host's password challenge before its deferred keys
    // are tried. A host that lists keyboard-interactive offers it as a first factor, so skip it while
    // publickey is listed too (otherwise the deferred key cannot help). After an agent sign the host
    // accepted an agent key, so the challenge is its second factor; ssh2 hides that partial success.
    if (
      attempt === 'keyboard-interactive' &&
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
    if (attempt === 'keyboard-interactive') {
      offeredKeyboardInteractive.add(config)
    }
    next((attempt ?? false) as Parameters<NextAuthHandler>[0])
  }
}

/** True once this config's handler held the host's first-factor challenge back for a deferred key. */
export function didDeferKeyboardInteractive(config: ConnectConfig): boolean {
  return deferredKeyboardInteractive.has(config)
}

/** True once this config's handler sent keyboard-interactive to the host. */
export function didOfferKeyboardInteractive(config: ConnectConfig): boolean {
  return offeredKeyboardInteractive.has(config)
}

export function getPassphrasePrivateKeyPath(config: ConnectConfig): string | undefined {
  return passphraseKeyPaths.get(config)
}

export function getAdvertisedAuthMethods(config: ConnectConfig): readonly string[] | undefined {
  return advertisedAuthMethods.get(config)
}

export function serverAdvertisesAuthMethod(
  config: ConnectConfig,
  method: AuthenticationType
): boolean {
  const advertised = advertisedAuthMethods.get(config)
  if (advertised === undefined) {
    return true
  }
  return advertised.includes(method === 'agent' ? 'publickey' : method)
}

export function serverAdvertisesOnlyGssapi(config: ConnectConfig): boolean {
  const advertised = advertisedAuthMethods.get(config)
  return (
    advertised !== undefined &&
    advertised.length > 0 &&
    advertised.every((method) => method.trim().toLowerCase().startsWith('gssapi'))
  )
}
