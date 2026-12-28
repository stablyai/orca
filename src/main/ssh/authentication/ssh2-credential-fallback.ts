import type { ConnectConfig } from 'ssh2'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import type { SshResolvedConfig } from '../config/ssh-g-config-resolution'
import {
  findEncryptedPrivateKeyPath,
  isUnencryptedPrivateKey,
  readHeldBackPrivateKeys,
  type SkippedIdentityFiles
} from './ssh-auth-resolution'
import type { SshCredentialKind } from '../connection/ssh-connection-callbacks'
import { buildConnectConfig } from '../connection/ssh-connect-config'
import type { resolveEffectiveProxy } from '../system-transport/ssh-proxy-command'
import {
  isAgentError,
  isAgentFallbackError,
  isAuthError,
  isGssapiOnlyDenial,
  isGssapiSystemSshFallbackCandidate,
  isPassphraseError,
  isSsh2AlgorithmNegotiationError,
  isSystemSshFallbackError,
  isUnansweredAgentSignatureError
} from '../connection/reconnect/ssh-reconnect-error-classification'
import { isHostKeyVerificationError } from '../host-keys/ssh-host-key-decision'
import { createCancelledConnectAttemptError } from '../connection/reconnect/ssh-connect-attempt-cancellation'
import {
  configurePrivateKeyAuthentication,
  didDeferKeyboardInteractive,
  didHostAcceptFirstFactor,
  didHostListAuthMethods,
  didHostListOnlyGssapi,
  didHostListPassword,
  didHostRefusePassword,
  didOfferKeyboardInteractive,
  doesHostStillListKeyboardInteractive,
  doesHostStillListPublicKey,
  getPassphrasePrivateKeyPath,
  mayHostAcceptPasswordOrChallenge
} from './ssh-private-key-authentication'

type EffectiveProxy = ReturnType<typeof resolveEffectiveProxy>

/** The first ssh2 attempt that failed, and what it was dialled with. */
type FailedSsh2Attempt = {
  config: ConnectConfig
  resolved: SshResolvedConfig | null
  effectiveProxy: EffectiveProxy
  skippedIdentityFiles?: SkippedIdentityFiles
  /** Why the Kerberos probe before this attempt failed; unset when none ran. */
  gssapiProbeError?: unknown
}

/** What the fallback ladder reads from and drives on its connection attempt; getters read live state. */
export type Ssh2CredentialFallbackHost = {
  target: SshTarget
  hasCredentialPrompter: () => boolean
  cachedPassphrase: () => string | null
  cachedPassword: () => string | null
  /** Caches a typed passphrase, unproven until the host accepts it; null forgets one that failed to open the key. */
  setCachedPassphrase: (value: string | null) => void
  setCachedPassword: (value: string) => void
  /** The host refused the cached password, so its next password question goes to the user. */
  markCachedPasswordRefused: () => void
  isKeyboardInteractiveCancelled: () => boolean
  isCurrentAttempt: () => boolean
  connect: (config: ConnectConfig) => Promise<void>
  respawnProxy: (config: ConnectConfig, proxy: EffectiveProxy) => void
  killProxyIfCurrent: () => void
  probeSystemSsh: (resolved: SshResolvedConfig | null, gssapiOnly?: boolean) => Promise<void>
  /** System OpenSSH ignores Orca's store, so a host pinned only there must stay on ssh2. */
  isPinnedByOrcaHostKeyStore: () => boolean
  resetSystemTransportIfCurrent: () => void
  requestCredential: (kind: SshCredentialKind, detail: string) => Promise<string | null | undefined>
}

/** Null once connected, else the error later methods continue from; a denied host, cancelled challenge or newer attempt throws. */
async function connectOrContinue(
  host: Ssh2CredentialFallbackHost,
  config: ConnectConfig,
  effectiveProxy: EffectiveProxy
): Promise<Error | null> {
  host.respawnProxy(config, effectiveProxy)
  try {
    await host.connect(config)
    return null
  } catch (err) {
    if (
      !(err instanceof Error) ||
      isHostKeyVerificationError(err) ||
      host.isKeyboardInteractiveCancelled() ||
      !host.isCurrentAttempt()
    ) {
      host.killProxyIfCurrent()
      throw err
    }
    return err
  }
}

/** Null once connected, else the error to continue from: OpenSSH also moves past a locked or refused key. */
async function promptPassphraseAndRetry(
  host: Ssh2CredentialFallbackHost,
  retryConfig: ConnectConfig,
  passphraseKeyPath: string | null | undefined,
  resolved: SshResolvedConfig | null,
  effectiveProxy: EffectiveProxy,
  authError: Error
): Promise<Error | null> {
  const detail =
    passphraseKeyPath || host.target.identityFile || resolved?.identityFile?.[0] || '(unknown)'
  const val = await host.requestCredential('passphrase', detail)
  if (!host.isCurrentAttempt()) {
    throw createCancelledConnectAttemptError()
  }
  if (!val) {
    return authError
  }
  host.setCachedPassphrase(val)
  retryConfig.passphrase = val
  const retryError = await connectOrContinue(host, retryConfig, effectiveProxy)
  if (!retryError) {
    return null
  }
  if (isPassphraseError(retryError)) {
    host.setCachedPassphrase(null)
    return retryError
  }
  if (isAgentFallbackError(retryError) && didHostListPassword(retryConfig)) {
    return retryError
  }
  host.killProxyIfCurrent()
  throw retryError
}

/** ssh2 parses privateKey before any auth method, so a locked key must be left out for a password to be sent. */
function buildKeylessConfig(
  host: Ssh2CredentialFallbackHost,
  resolved: SshResolvedConfig | null
): ConnectConfig {
  return buildConnectConfig(host.target, resolved, { keyboardInteractiveOnly: true })
}

/**
 * True when an agent dial failed while the host still waited for a keyboard-interactive challenge.
 * ssh2 moves to the next method right after an agent error, marking the challenge offered on a dead socket.
 */
function didAgentAbortKeyboardInteractive(config: ConnectConfig, error: Error): boolean {
  return isAgentError(error) && doesHostStillListKeyboardInteractive(config)
}

type NoAgentFallbackOutcome =
  | { connected: true }
  | {
      connected: false
      authError: Error
      credentialRetryConfig: ConnectConfig
      passphrasePromptHandled: boolean
    }

/** After an agent-enabled first dial fails, try direct keys and any skipped host challenge without the agent. */
async function tryNoAgentFallback(
  host: Ssh2CredentialFallbackHost,
  { config, resolved, effectiveProxy, skippedIdentityFiles }: FailedSsh2Attempt,
  authError: Error
): Promise<NoAgentFallbackOutcome> {
  if (!isAgentFallbackError(authError) || !config.agent || didHostListOnlyGssapi(config)) {
    return {
      connected: false,
      authError,
      credentialRetryConfig: config,
      passphrasePromptHandled: false
    }
  }
  const passwordRefused =
    didAgentAbortKeyboardInteractive(config, authError) && didHostRefusePassword(config)
  if (config.privateKey) {
    // An explicit unencrypted key already ran on `config`; if a missing agent then aborted before
    // keyboard-interactive could run, offer the host's challenge without the agent or rejected key.
    if (!didAgentAbortKeyboardInteractive(config, authError)) {
      return {
        connected: false,
        authError,
        credentialRetryConfig: config,
        passphrasePromptHandled: false
      }
    }
    if (passwordRefused) {
      host.markCachedPasswordRefused()
    }
    const challengeConfig = buildKeylessConfig(host, resolved)
    const challengeError = await connectOrContinue(host, challengeConfig, effectiveProxy)
    return challengeError
      ? {
          connected: false,
          authError: challengeError,
          credentialRetryConfig: challengeConfig,
          passphrasePromptHandled: false
        }
      : { connected: true }
  }

  const keyConfig = buildConnectConfig(host.target, resolved, {
    includeAgent: false,
    includePrivateKey: true,
    skippedIdentityFiles
  })
  const cachedPassphrase = host.cachedPassphrase()
  if (cachedPassphrase) {
    keyConfig.passphrase = cachedPassphrase
  }
  const cachedPassword = host.cachedPassword()
  if (cachedPassword && !passwordRefused) {
    keyConfig.password = cachedPassword
  }
  let nextError = authError
  let passphrasePromptHandled = false
  if (
    keyConfig.privateKey ||
    (keyConfig.password && mayHostAcceptPasswordOrChallenge(config)) ||
    didAgentAbortKeyboardInteractive(config, nextError)
  ) {
    const keyError = await connectOrContinue(host, keyConfig, effectiveProxy)
    if (!keyError) {
      return { connected: true }
    }
    nextError = keyError
    const passphraseKeyPath = getPassphrasePrivateKeyPath(keyConfig)
    // Try Kerberos before encrypted-key prompts; prompt only if the reactive probe fails.
    if (
      (isPassphraseError(nextError) || passphraseKeyPath) &&
      !host.cachedPassphrase() &&
      !isGssapiSystemSshFallbackCandidate(nextError, host.target, resolved)
    ) {
      passphrasePromptHandled = true
      const retryError = await promptPassphraseAndRetry(
        host,
        keyConfig,
        passphraseKeyPath,
        resolved,
        effectiveProxy,
        nextError
      )
      if (!retryError) {
        return { connected: true }
      }
      nextError = retryError
    }
    // MaxAuthTries may drop the key retry before its deferred host challenge; offer that challenge alone.
    if (
      isAgentFallbackError(nextError) &&
      didDeferKeyboardInteractive(config) &&
      !didOfferKeyboardInteractive(keyConfig)
    ) {
      const challengeError = await connectOrContinue(
        host,
        buildKeylessConfig(host, resolved),
        effectiveProxy
      )
      if (!challengeError) {
        return { connected: true }
      }
      nextError = challengeError
    }
  }
  return {
    connected: false,
    authError: nextError,
    credentialRetryConfig: keyConfig,
    passphrasePromptHandled
  }
}

/** True once connected, false to go on; throws for a host that accepts only Kerberos, as no key or password can sign in. */
async function connectOrRejectGssapiOnlyHost(
  host: Ssh2CredentialFallbackHost,
  { config, resolved, effectiveProxy }: FailedSsh2Attempt,
  firstError: Error,
  authError: Error,
  gssapiError: unknown
): Promise<boolean> {
  let listedConfig = config
  // A locked key fails before ssh2 dials, so ask for the methods if neither the probe nor an earlier password shows them.
  if (
    isPassphraseError(firstError) &&
    gssapiError instanceof Error &&
    !isAuthError(gssapiError) &&
    !host.cachedPassword()
  ) {
    listedConfig = buildKeylessConfig(host, resolved)
    listedConfig.tryKeyboard = false
    // Any other failure leaves the answer open, so the usual sign-in goes on.
    if (!(await connectOrContinue(host, listedConfig, effectiveProxy))) {
      return true
    }
  }
  if (didHostListOnlyGssapi(listedConfig) || isGssapiOnlyDenial(gssapiError)) {
    host.killProxyIfCurrent()
    // Only the probe's own error tells a lost network from a refusal.
    throw gssapiError ?? authError
  }
  return false
}

/** True once connected with a key the agent dial held back; false leaves the sign-in where it was. */
async function connectWithHeldBackKeys(
  host: Ssh2CredentialFallbackHost,
  { config, resolved, effectiveProxy }: FailedSsh2Attempt,
  authError: Error
): Promise<boolean> {
  if (
    !config.agent ||
    !config.privateKey ||
    !isAgentFallbackError(authError) ||
    !doesHostStillListPublicKey(config) ||
    didHostAcceptFirstFactor(config)
  ) {
    return false
  }
  const heldBackKeys = await readHeldBackPrivateKeys(host.target, resolved)
  const unencryptedKeys = heldBackKeys.filter((key) => isUnencryptedPrivateKey(key.contents))
  // Someone who signs in with a password or challenge must not get a new passphrase prompt.
  const encryptedKeys = mayHostAcceptPasswordOrChallenge(config)
    ? []
    : heldBackKeys.filter((key) => findEncryptedPrivateKeyPath([key]))
  const cachedPassphrase = host.cachedPassphrase()
  const typedPassphrase =
    encryptedKeys.length > 0 && !cachedPassphrase && host.hasCredentialPrompter()
      ? await host.requestCredential('passphrase', encryptedKeys[0].path)
      : null
  if (!host.isCurrentAttempt()) {
    throw createCancelledConnectAttemptError()
  }
  if (typedPassphrase) {
    host.setCachedPassphrase(typedPassphrase)
  }
  const passphrase = cachedPassphrase || typedPassphrase
  // ssh2 checks the passphrase on the first key only, so an encrypted one leads.
  const keys = passphrase ? [...encryptedKeys, ...unencryptedKeys] : unencryptedKeys
  if (keys.length === 0) {
    return false
  }
  const keyConfig = buildKeylessConfig(host, resolved)
  keyConfig.tryKeyboard = false
  if (passphrase) {
    keyConfig.passphrase = passphrase
  }
  configurePrivateKeyAuthentication(keyConfig, keys)
  const keyError = await connectOrContinue(host, keyConfig, effectiveProxy)
  if (keyError && isPassphraseError(keyError)) {
    host.setCachedPassphrase(null)
  }
  return !keyError
}

/** Walks the transport and credential fallbacks after the first ssh2 attempt fails; resolves once one connects. */
export async function recoverFailedSsh2Attempt(
  err: unknown,
  attempt: FailedSsh2Attempt,
  host: Ssh2CredentialFallbackHost
): Promise<void> {
  const { config, resolved, effectiveProxy, skippedIdentityFiles } = attempt
  if (!(err instanceof Error)) {
    host.killProxyIfCurrent()
    throw err
  }

  // Generation is authoritative: stale verifier denials are unrecorded, so generic handshake errors must not trigger orphan credential/transport fallback.
  if (!host.isCurrentAttempt()) {
    host.killProxyIfCurrent()
    throw err
  }

  // Denied keys are final: credentials could disclose secrets, and system SSH may ignore disagreement with our own trust store.
  if (isHostKeyVerificationError(err)) {
    host.killProxyIfCurrent()
    throw err
  }

  // Cancellation, or a user who is away, must stop the credential and transport fallback chain.
  if (host.isKeyboardInteractiveCancelled() || isUnansweredAgentSignatureError(err)) {
    host.killProxyIfCurrent()
    throw err
  }

  if (isSystemSshFallbackError(err)) {
    host.killProxyIfCurrent()
    try {
      // Why: on macOS, per-app network policy can block Orca's direct TCP socket while the system OpenSSH binary is still allowed.
      await host.probeSystemSsh(resolved)
      return
    } catch {
      host.resetSystemTransportIfCurrent()
      throw err
    }
  }

  // A pinned host that suddenly shares no algorithm could be an impostor steering Orca away from its pin.
  if (isSsh2AlgorithmNegotiationError(err) && !host.isPinnedByOrcaHostKeyStore()) {
    host.killProxyIfCurrent()
    try {
      await host.probeSystemSsh(resolved)
      return
    } catch (probeErr) {
      host.resetSystemTransportIfCurrent()
      // ssh2 can never reach this host, so the system SSH failure is the one the user can act on.
      throw probeErr
    }
  }

  let authError = err
  let gssapiError = attempt.gssapiProbeError

  // ssh2 parses encrypted keys before agent auth; try agent first, then direct key/challenge fallback.
  const noAgentFallback = await tryNoAgentFallback(host, attempt, authError)
  if (noAgentFallback.connected) {
    return
  }
  authError = noAgentFallback.authError
  const { credentialRetryConfig, passphrasePromptHandled } = noAgentFallback

  // Try Kerberos system SSH before interactive credential fallback.
  if (isGssapiSystemSshFallbackCandidate(authError, host.target, resolved)) {
    host.killProxyIfCurrent()
    try {
      await host.probeSystemSsh(resolved, true)
      return
    } catch (probeErr) {
      host.resetSystemTransportIfCurrent()
      gssapiError = probeErr
    }
    // Publish cancellation, not stale auth failure, when another attempt supersedes the probe.
    if (!host.isCurrentAttempt()) {
      throw createCancelledConnectAttemptError()
    }
  }

  if (await connectOrRejectGssapiOnlyHost(host, attempt, err, authError, gssapiError)) {
    return
  }

  // A locked key failed the first dial before the cached password was sent, so send it without the key.
  const unsentPassword = isPassphraseError(err) ? host.cachedPassword() : null
  if (unsentPassword) {
    const keylessConfig = buildKeylessConfig(host, resolved)
    keylessConfig.password = unsentPassword
    const passwordError = await connectOrContinue(host, keylessConfig, effectiveProxy)
    if (!passwordError) {
      return
    }
    // A host that takes no password still needs the locked key, so go on to its passphrase.
    if (didHostListPassword(keylessConfig) || !isAgentFallbackError(passwordError)) {
      host.killProxyIfCurrent()
      throw passwordError
    }
  }

  if (await connectWithHeldBackKeys(host, attempt, authError)) {
    return
  }

  if (!host.hasCredentialPrompter()) {
    host.killProxyIfCurrent()
    throw authError
  }

  // Encrypted-key retries need a fresh proxy socket after ssh2 may have destroyed it.
  const passphraseKeyPath = getPassphrasePrivateKeyPath(credentialRetryConfig)
  if (
    (isPassphraseError(authError) || passphraseKeyPath) &&
    !host.cachedPassphrase() &&
    !passphrasePromptHandled
  ) {
    const retryError = await promptPassphraseAndRetry(
      host,
      credentialRetryConfig,
      passphraseKeyPath,
      resolved,
      effectiveProxy,
      authError
    )
    if (!retryError) {
      return
    }
    authError = retryError
  }
  // Agent failures can fall back to password only on the selected no-agent config.
  let passwordConfig = credentialRetryConfig
  let canTryPassword =
    isAgentFallbackError(authError) &&
    mayHostAcceptPasswordOrChallenge(
      didHostListAuthMethods(credentialRetryConfig) ? credentialRetryConfig : config
    )
  if (isPassphraseError(authError)) {
    if (passphraseKeyPath) {
      skippedIdentityFiles?.set(passphraseKeyPath, 'it could not be unlocked')
    }
    passwordConfig = buildKeylessConfig(host, resolved)
    // The locked key failed before ssh2 dialled, or an unavailable agent aborted before the host's
    // keyboard-interactive challenge could run; dial without keys so the host lists methods or asks.
    if (
      (isPassphraseError(err) && !unsentPassword) ||
      didAgentAbortKeyboardInteractive(config, err)
    ) {
      if (didHostRefusePassword(config)) {
        host.markCachedPasswordRefused()
      }
      const keylessError = await connectOrContinue(host, passwordConfig, effectiveProxy)
      if (!keylessError) {
        return
      }
      // The host's challenge asked for the password and refused it, so that is the failure to report.
      if (host.cachedPassword()) {
        authError = keylessError
      }
    }
    canTryPassword = didHostListPassword(isPassphraseError(err) ? passwordConfig : config)
  }
  if (canTryPassword && !host.cachedPassword()) {
    const val = await host.requestCredential('password', config.host || host.target.label)
    if (val) {
      host.setCachedPassword(val)
      passwordConfig.password = val
      host.respawnProxy(passwordConfig, effectiveProxy)
      await host.connect(passwordConfig)
      return
    }
  }
  host.killProxyIfCurrent()
  throw authError
}
