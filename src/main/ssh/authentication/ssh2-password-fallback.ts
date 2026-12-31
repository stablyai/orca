import type { ConnectConfig } from 'ssh2'
import { createCancelledConnectAttemptError } from '../connection/reconnect/ssh-connect-attempt-cancellation'
import {
  isAgentError,
  isAgentFallbackError,
  isPassphraseError
} from '../connection/reconnect/ssh-reconnect-error-classification'
import type { SkippedIdentityFiles } from './ssh-auth-resolution'
import {
  configurePrivateKeyAuthentication,
  didHostAcceptFirstFactor,
  didHostListAuthMethods,
  didHostListOnlyGssapi,
  didHostListPassword,
  didHostRefusePassword,
  doesHostStillListKeyboardInteractive,
  getAcceptedFirstFactorKeys,
  mayHostAcceptPasswordOrChallenge
} from './ssh-private-key-authentication'

type PasswordFallbackHost = {
  target: { label: string }
  cachedPassword: () => string | null
  setCachedPassword: (value: string) => void
  markCachedPasswordRefused: () => void
  isCurrentAttempt: () => boolean
  connect: (config: ConnectConfig) => Promise<void>
  requestCredential: (kind: 'password', detail: string) => Promise<string | null | undefined>
}

export function didAgentAbortKeyboardInteractive(config: ConnectConfig, error: Error): boolean {
  return isAgentError(error) && doesHostStillListKeyboardInteractive(config)
}

export function attachForwardingOnlyAgent(
  target: ConnectConfig,
  source: ConnectConfig,
  onPasswordRefused?: () => void
): void {
  if (source.agentForward && source.agent && !target.agent && !target.privateKey) {
    target.agent = source.agent
    target.agentForward = true
    configurePrivateKeyAuthentication(target, [], undefined, {
      offerAgent: false,
      onPasswordRefused
    })
  }
}

export function buildPasswordRetryConfig(
  buildKeylessConfig: () => ConnectConfig,
  initialConfig: ConnectConfig,
  retry: ConnectConfig,
  error: Error,
  onPasswordRefused?: () => void
): ConnectConfig {
  // A new connection must repeat accepted first factors, but never retry a rejected key.
  const dropKey = isPassphraseError(error) || (retry.privateKey && !didHostAcceptFirstFactor(retry))
  let passwordConfig: ConnectConfig
  if (dropKey) {
    passwordConfig = buildKeylessConfig()
  } else if (retry.privateKey && didHostAcceptFirstFactor(retry)) {
    const acceptedKeys = getAcceptedFirstFactorKeys(retry)
    if (acceptedKeys.length > 0) {
      passwordConfig = buildKeylessConfig()
      passwordConfig.passphrase = retry.passphrase
      const agentSource = retry.agent ? retry : initialConfig
      if (agentSource.agentForward && agentSource.agent) {
        passwordConfig.agent = agentSource.agent
        passwordConfig.agentForward = true
      }
      configurePrivateKeyAuthentication(passwordConfig, [...acceptedKeys], acceptedKeys[0].path, {
        offerAgent: false,
        onPasswordRefused
      })
    } else {
      passwordConfig = retry
    }
  } else {
    passwordConfig = retry
  }
  attachForwardingOnlyAgent(passwordConfig, initialConfig, onPasswordRefused)
  return passwordConfig
}

export async function retryAbortedChallenge(
  host: Pick<PasswordFallbackHost, 'markCachedPasswordRefused' | 'cachedPassword'>,
  config: ConnectConfig,
  firstError: Error,
  authError: Error,
  alreadyOffered: boolean,
  buildKeylessConfig: () => ConnectConfig,
  connectOrContinue: (config: ConnectConfig) => Promise<Error | null>
): Promise<
  { connected: true } | { connected: false; authError: Error; challengeConfig?: ConnectConfig }
> {
  if (
    alreadyOffered ||
    !config.agent ||
    !config.privateKey ||
    didHostListOnlyGssapi(config) ||
    !didAgentAbortKeyboardInteractive(config, firstError)
  ) {
    return { connected: false, authError }
  }
  if (didHostRefusePassword(config)) {
    host.markCachedPasswordRefused()
  }
  const challengeConfig = buildKeylessConfig()
  const challengeError = await connectOrContinue(challengeConfig)
  if (!challengeError) {
    return { connected: true }
  }
  const nextError =
    !isPassphraseError(authError) || host.cachedPassword() ? challengeError : authError
  return { connected: false, authError: nextError, challengeConfig }
}

/** Finishes passphrase-failure keyless discovery and interactive password fallback. */
export async function tryInteractivePasswordFallback(
  host: PasswordFallbackHost,
  options: {
    config: ConnectConfig
    skippedIdentityFiles?: SkippedIdentityFiles
    firstError: Error
    authError: Error
    credentialRetryConfig: ConnectConfig
    methodSourceConfig: ConnectConfig
    discoveredConfig: ConnectConfig
    passphraseKeyPath: string | null | undefined
    triedUnsentPassword: boolean
    offeredAbortedChallenge: boolean
    buildKeylessConfig: () => ConnectConfig
    connectOrContinue: (config: ConnectConfig) => Promise<Error | null>
    respawnProxy: (config: ConnectConfig) => void
  }
): Promise<Error | null> {
  const { config, skippedIdentityFiles } = options
  let { authError } = options
  const onPasswordRefused = (): void => {
    if (host.isCurrentAttempt()) {
      host.markCachedPasswordRefused()
    }
  }
  const passwordConfig = buildPasswordRetryConfig(
    options.buildKeylessConfig,
    config,
    options.credentialRetryConfig,
    authError,
    onPasswordRefused
  )
  const finalMethodSource = didHostListAuthMethods(options.credentialRetryConfig)
    ? options.credentialRetryConfig
    : options.methodSourceConfig
  let canTryPassword =
    isAgentFallbackError(authError) && mayHostAcceptPasswordOrChallenge(finalMethodSource)
  if (isPassphraseError(authError)) {
    if (options.passphraseKeyPath) {
      skippedIdentityFiles?.set(options.passphraseKeyPath, 'it could not be unlocked')
    }
    const discoveredPasswordOnly =
      didHostListPassword(options.discoveredConfig) &&
      !doesHostStillListKeyboardInteractive(options.discoveredConfig)
    if (
      (isPassphraseError(options.firstError) &&
        !options.triedUnsentPassword &&
        !discoveredPasswordOnly) ||
      (didAgentAbortKeyboardInteractive(config, options.firstError) &&
        !options.offeredAbortedChallenge)
    ) {
      if (didHostRefusePassword(config)) {
        host.markCachedPasswordRefused()
      }
      const keylessError = await options.connectOrContinue(passwordConfig)
      if (!keylessError) {
        return null
      }
      if (host.cachedPassword()) {
        authError = keylessError
      }
    }
    canTryPassword = didHostListPassword(
      isPassphraseError(options.firstError) && !discoveredPasswordOnly
        ? passwordConfig
        : finalMethodSource
    )
  }
  if (canTryPassword && !host.cachedPassword()) {
    const val = await host.requestCredential('password', config.host || host.target.label)
    if (!host.isCurrentAttempt()) {
      throw createCancelledConnectAttemptError()
    }
    if (val) {
      host.setCachedPassword(val)
      passwordConfig.password = val
      options.respawnProxy(passwordConfig)
      await host.connect(passwordConfig)
      return null
    }
  }
  return authError
}
