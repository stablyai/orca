import type { ConnectConfig } from 'ssh2'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import type { SshResolvedConfig } from '../config/ssh-g-config-resolution'
import type { SkippedIdentityFiles } from './ssh-auth-resolution'
import type { SshCredentialKind } from '../connection/ssh-connection-callbacks'
import { buildConnectConfig } from '../connection/ssh-connect-config'
import type { resolveEffectiveProxy } from '../system-transport/ssh-proxy-command'
import {
  isAgentFallbackError,
  isAuthError,
  isGssapiOnlyDenial,
  isGssapiSystemSshFallbackCandidate,
  isPassphraseError,
  isSsh2AlgorithmNegotiationError,
  isSystemSshFallbackError
} from '../connection/reconnect/ssh-reconnect-error-classification'
import { isHostKeyVerificationError } from '../host-keys/ssh-host-key-decision'
import { createCancelledConnectAttemptError } from '../connection/reconnect/ssh-connect-attempt-cancellation'
import {
  didDeferKeyboardInteractive,
  didHostListOnlyGssapi,
  didHostListPassword,
  didOfferKeyboardInteractive,
  getPassphrasePrivateKeyPath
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

/** On macOS, per-app network policy can block Orca's direct TCP socket while the system OpenSSH binary is still allowed. */
async function connectThroughSystemSsh(
  host: Ssh2CredentialFallbackHost,
  resolved: SshResolvedConfig | null,
  networkError: Error
): Promise<void> {
  host.killProxyIfCurrent()
  try {
    await host.probeSystemSsh(resolved)
  } catch {
    host.resetSystemTransportIfCurrent()
    throw networkError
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
  // A locked key fails before ssh2 dials, so ask a host the Kerberos probe got no answer from for its methods.
  if (isPassphraseError(firstError) && gssapiError instanceof Error && !isAuthError(gssapiError)) {
    listedConfig = buildKeylessConfig(host, resolved)
    listedConfig.tryKeyboard = false
    const listError = await connectOrContinue(host, listedConfig, effectiveProxy)
    if (!listError) {
      return true
    }
    if (isSystemSshFallbackError(listError)) {
      await connectThroughSystemSsh(host, resolved, listError)
      return true
    }
    if (!isAuthError(listError)) {
      host.killProxyIfCurrent()
      throw listError
    }
  }
  if (didHostListOnlyGssapi(listedConfig) || isGssapiOnlyDenial(gssapiError)) {
    host.killProxyIfCurrent()
    // Only the probe's own error tells a lost network from a refusal.
    throw gssapiError ?? authError
  }
  return false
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

  // Cancellation must stop the credential and transport fallback chain.
  if (host.isKeyboardInteractiveCancelled()) {
    host.killProxyIfCurrent()
    throw err
  }

  if (isSystemSshFallbackError(err)) {
    await connectThroughSystemSsh(host, resolved, err)
    return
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
  let passphrasePromptHandled = false
  let credentialRetryConfig = config
  let gssapiError = attempt.gssapiProbeError

  // ssh2 parses encrypted keys before agent auth; try agent first, then direct key fallback.
  if (
    isAgentFallbackError(authError) &&
    config.agent &&
    !config.privateKey &&
    !didHostListOnlyGssapi(config)
  ) {
    const keyConfig = buildConnectConfig(host.target, resolved, {
      includeAgent: false,
      includePrivateKey: true,
      skippedIdentityFiles
    })
    // After agent failure, later credential retries must use the selected key config.
    credentialRetryConfig = keyConfig
    const cachedPassphrase = host.cachedPassphrase()
    if (cachedPassphrase) {
      keyConfig.passphrase = cachedPassphrase
    }
    const cachedPassword = host.cachedPassword()
    if (cachedPassword) {
      keyConfig.password = cachedPassword
    }
    if (keyConfig.privateKey || keyConfig.password) {
      const keyError = await connectOrContinue(host, keyConfig, effectiveProxy)
      if (!keyError) {
        return
      }
      authError = keyError
      const passphraseKeyPath = getPassphrasePrivateKeyPath(keyConfig)
      // Try Kerberos before encrypted-key prompts; prompt only if the reactive probe fails.
      if (
        (isPassphraseError(authError) || passphraseKeyPath) &&
        !host.cachedPassphrase() &&
        !isGssapiSystemSshFallbackCandidate(authError, host.target, resolved)
      ) {
        passphrasePromptHandled = true
        const retryError = await promptPassphraseAndRetry(
          host,
          keyConfig,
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
      // MaxAuthTries may drop the key retry before its deferred host challenge; offer that challenge alone.
      if (
        isAgentFallbackError(authError) &&
        didDeferKeyboardInteractive(config) &&
        !didOfferKeyboardInteractive(keyConfig)
      ) {
        const challengeError = await connectOrContinue(
          host,
          buildKeylessConfig(host, resolved),
          effectiveProxy
        )
        if (!challengeError) {
          return
        }
        authError = challengeError
      }
    }
  }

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
  let canTryPassword = isAgentFallbackError(authError)
  if (isPassphraseError(authError)) {
    if (passphraseKeyPath) {
      skippedIdentityFiles?.set(passphraseKeyPath, 'it could not be unlocked')
    }
    passwordConfig = buildKeylessConfig(host, resolved)
    // The locked key failed before ssh2 dialled, so the host has yet to list its methods or show its own challenge.
    if (isPassphraseError(err) && !unsentPassword) {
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
