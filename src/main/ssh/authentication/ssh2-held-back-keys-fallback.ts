import type { ConnectConfig } from 'ssh2'
import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import type { SshResolvedConfig } from '../config/ssh-g-config-resolution'
import type { SshCredentialKind } from '../connection/ssh-connection-callbacks'
import { createCancelledConnectAttemptError } from '../connection/reconnect/ssh-connect-attempt-cancellation'
import {
  isAgentFallbackError,
  isGssapiOnlyDenial,
  isPassphraseError
} from '../connection/reconnect/ssh-reconnect-error-classification'
import {
  canUnlockPrivateKey,
  canUnlockPrivateKeyFile,
  readHeldBackEncryptedKeys,
  readHeldBackUnencryptedKeys,
  type PrivateKeyFile,
  type SkippedIdentityFiles
} from './ssh-auth-resolution'
import {
  configurePrivateKeyAuthentication,
  didHostAcceptFirstFactor,
  didHostListAuthMethods,
  didHostRefusePassword,
  didOfferKeyboardInteractive,
  doesHostStillListPublicKey,
  getPassphrasePrivateKeyPath
} from './ssh-private-key-authentication'

type HeldBackKeysHost = {
  target: SshTarget
  hasCredentialPrompter: () => boolean
  cachedPassphrase: () => string | null
  setCachedPassphrase: (value: string | null) => void
  markCachedPasswordRefused: () => void
  isCurrentAttempt: () => boolean
  killProxyIfCurrent: () => void
  requestCredential: (kind: SshCredentialKind, detail: string) => Promise<string | null | undefined>
}

type HeldBackKeysContext = {
  host: HeldBackKeysHost
  config: ConnectConfig
  /** Config that already ran direct keys (e.g., no-agent first dial or post-agent key dial). */
  sourceConfig?: ConnectConfig
  /** Optional method-discovery config from earlier GSSAPI check. */
  discoveredConfig?: ConnectConfig
  resolved: SshResolvedConfig | null
  skippedIdentityFiles?: SkippedIdentityFiles
  authError: Error
  gssapi: { probed: boolean; error: unknown }
  buildKeylessConfig: () => ConnectConfig
  connectOrContinue: (config: ConnectConfig) => Promise<Error | null>
  tryGssapiProbe: () => Promise<boolean>
}

type HeldBackKeysOutcome =
  | { connected: true }
  | {
      connected: false
      authError: Error
      credentialRetryConfig?: ConnectConfig
      offeredKeyboardInteractive: boolean
      passphraseHandled: boolean
    }

type EncryptedKeysRunState = {
  authError: Error
  lastKeyConfig?: ConnectConfig
  offeredKeyboardInteractive: boolean
  passphraseHandled: boolean
  hostStoppedPublicKey: boolean
}

export function mayHostAcceptPublicKey(config: ConnectConfig): boolean {
  return !didHostListAuthMethods(config) || doesHostStillListPublicKey(config)
}

export async function forgetFailedPassphrase(
  host: Pick<
    HeldBackKeysHost,
    'target' | 'cachedPassphrase' | 'setCachedPassphrase' | 'isCurrentAttempt'
  >,
  config: ConnectConfig,
  error: Error,
  resolved: SshResolvedConfig | null
): Promise<void> {
  const { privateKey, passphrase } = config
  if (!privateKey || typeof passphrase !== 'string' || passphrase !== host.cachedPassphrase()) {
    return
  }
  const encryptedPath = getPassphrasePrivateKeyPath(config)
  if (isPassphraseError(error)) {
    // Before dialing, no other identity was tried; keep the passphrase if it unlocks another key.
    const encryptedKeys = await readHeldBackEncryptedKeys(host.target, resolved)
    if (!host.isCurrentAttempt()) {
      throw createCancelledConnectAttemptError()
    }
    const matchesAnotherKey = encryptedKeys.some(
      (key) => key.path !== encryptedPath && canUnlockPrivateKey(key.contents, passphrase)
    )
    if (!matchesAnotherKey && host.cachedPassphrase() === passphrase) {
      host.setCachedPassphrase(null)
    }
    return
  }
  if (encryptedPath && !(await canUnlockPrivateKeyFile(encryptedPath, passphrase))) {
    if (!host.isCurrentAttempt()) {
      throw createCancelledConnectAttemptError()
    }
    if (host.cachedPassphrase() === passphrase) {
      host.setCachedPassphrase(null)
    }
  }
}

function buildHeldBackKeyConfig(
  buildKeylessConfig: () => ConnectConfig,
  config: ConnectConfig,
  sourceConfig: ConnectConfig,
  keys: PrivateKeyFile[],
  options: {
    passphraseKeyPath?: string
    tryKeyboard?: boolean
    deferKeyboardInteractive?: () => boolean
    onPasswordRefused?: () => void
  } = {}
): ConnectConfig {
  const keyConfig = buildKeylessConfig()
  keyConfig.tryKeyboard = options.tryKeyboard ?? false
  // The agent is here for forwarding only; its sign-in already failed.
  keyConfig.agent = config.agent
  keyConfig.agentForward = config.agentForward
  const passwordRefused = didHostRefusePassword(config) || didHostRefusePassword(sourceConfig)
  configurePrivateKeyAuthentication(keyConfig, keys, options.passphraseKeyPath, {
    offerAgent: false,
    passwordAfterKey: passwordRefused ? undefined : (sourceConfig.password ?? config.password),
    deferKeyboardInteractive: options.deferKeyboardInteractive,
    onPasswordRefused: options.onPasswordRefused
  })
  return keyConfig
}

async function dialEncryptedKey(
  context: HeldBackKeysContext,
  state: EncryptedKeysRunState,
  key: PrivateKeyFile,
  passphrase: string,
  hasMoreKeys: boolean
): Promise<Error | null> {
  const { host, config, buildKeylessConfig, connectOrContinue } = context
  const sourceConfig = context.sourceConfig ?? config
  const tryKeyboard = host.hasCredentialPrompter()
  const deferChallenge =
    hasMoreKeys ||
    didOfferKeyboardInteractive(config) ||
    didOfferKeyboardInteractive(sourceConfig) ||
    state.offeredKeyboardInteractive
  const keyConfig = buildHeldBackKeyConfig(buildKeylessConfig, config, sourceConfig, [key], {
    passphraseKeyPath: key.path,
    tryKeyboard,
    deferKeyboardInteractive: () => deferChallenge,
    onPasswordRefused: () => {
      if (host.isCurrentAttempt()) {
        host.markCachedPasswordRefused()
      }
    }
  })
  keyConfig.passphrase = passphrase
  // Partial success overrides challenge deferral, so mark a refused password before any held-back dial.
  if (tryKeyboard && (didHostRefusePassword(config) || didHostRefusePassword(sourceConfig))) {
    host.markCachedPasswordRefused()
  }
  const keyError = await connectOrContinue(keyConfig)
  if (!keyError) {
    return null
  }
  if (!isPassphraseError(keyError)) {
    state.lastKeyConfig = keyConfig
    state.offeredKeyboardInteractive ||= didOfferKeyboardInteractive(keyConfig)
    state.hostStoppedPublicKey =
      didHostAcceptFirstFactor(keyConfig) || !mayHostAcceptPublicKey(keyConfig)
  }
  return keyError
}

function partitionByCachedPassphrase(
  encryptedKeys: PrivateKeyFile[],
  cachedPassphrase: string | null
): { cachedMatches: PrivateKeyFile[]; remainingKeys: PrivateKeyFile[] } {
  if (!cachedPassphrase) {
    return { cachedMatches: [], remainingKeys: encryptedKeys }
  }
  const cachedMatches: PrivateKeyFile[] = []
  const remainingKeys: PrivateKeyFile[] = []
  for (const key of encryptedKeys) {
    if (canUnlockPrivateKey(key.contents, cachedPassphrase)) {
      cachedMatches.push(key)
    } else {
      remainingKeys.push(key)
    }
  }
  return { cachedMatches, remainingKeys }
}

async function tryCachedEncryptedKeys(
  context: HeldBackKeysContext,
  state: EncryptedKeysRunState,
  cachedMatches: PrivateKeyFile[],
  cachedPassphrase: string,
  hasPromptableRemainder: boolean
): Promise<boolean> {
  const { host } = context
  for (let i = 0; i < cachedMatches.length; i += 1) {
    if (!host.isCurrentAttempt()) {
      throw createCancelledConnectAttemptError()
    }
    const hasMoreKeys = i < cachedMatches.length - 1 || hasPromptableRemainder
    const keyError = await dialEncryptedKey(
      context,
      state,
      cachedMatches[i],
      cachedPassphrase,
      hasMoreKeys
    )
    if (!keyError) {
      return true
    }
    if (!isAgentFallbackError(keyError)) {
      host.killProxyIfCurrent()
      throw keyError
    }
    state.authError = keyError
    if (state.hostStoppedPublicKey) {
      return false
    }
  }
  return false
}

async function probeReactiveGssapiBeforePrompt(context: HeldBackKeysContext): Promise<boolean> {
  const { host, resolved, gssapi, tryGssapiProbe } = context
  if (
    gssapi.probed ||
    host.target.gssapiAuthentication === true ||
    resolved?.gssapiAuthentication !== true
  ) {
    return false
  }
  gssapi.probed = true
  if (await tryGssapiProbe()) {
    return true
  }
  if (isGssapiOnlyDenial(gssapi.error)) {
    host.killProxyIfCurrent()
    throw gssapi.error
  }
  return false
}

async function promptRemainingEncryptedKeys(
  context: HeldBackKeysContext,
  state: EncryptedKeysRunState,
  remainingKeys: PrivateKeyFile[]
): Promise<boolean> {
  const { host, skippedIdentityFiles } = context
  for (let i = 0; i < remainingKeys.length; i += 1) {
    if (!host.isCurrentAttempt()) {
      throw createCancelledConnectAttemptError()
    }
    const key = remainingKeys[i]
    const hasMoreKeys = i < remainingKeys.length - 1
    const cachedPassphrase = host.cachedPassphrase()
    let keyError: Error | null
    if (cachedPassphrase && canUnlockPrivateKey(key.contents, cachedPassphrase)) {
      keyError = await dialEncryptedKey(context, state, key, cachedPassphrase, hasMoreKeys)
      if (!keyError) {
        return true
      }
    } else {
      state.passphraseHandled = true
      const val = await host.requestCredential('passphrase', key.path)
      if (!host.isCurrentAttempt()) {
        throw createCancelledConnectAttemptError()
      }
      if (!val) {
        skippedIdentityFiles?.set(key.path, 'it could not be unlocked')
        continue
      }
      host.setCachedPassphrase(val)
      keyError = await dialEncryptedKey(context, state, key, val, hasMoreKeys)
      if (!keyError) {
        return true
      }
      if (isPassphraseError(keyError)) {
        host.setCachedPassphrase(null)
        skippedIdentityFiles?.set(key.path, 'it could not be unlocked')
        state.authError = keyError
        continue
      }
    }
    if (!isAgentFallbackError(keyError)) {
      host.killProxyIfCurrent()
      throw keyError
    }
    state.authError = keyError
    if (state.hostStoppedPublicKey) {
      return false
    }
  }
  return false
}

async function tryUnencryptedHeldBackKeys(
  context: HeldBackKeysContext,
  state: EncryptedKeysRunState
): Promise<boolean> {
  const { host, config, resolved, buildKeylessConfig, connectOrContinue } = context
  const unencryptedKeys = await readHeldBackUnencryptedKeys(host.target, resolved)
  if (!host.isCurrentAttempt()) {
    throw createCancelledConnectAttemptError()
  }
  if (unencryptedKeys.length === 0) {
    return false
  }
  const unencryptedConfig = buildHeldBackKeyConfig(
    buildKeylessConfig,
    config,
    context.sourceConfig ?? config,
    unencryptedKeys,
    {
      tryKeyboard: host.hasCredentialPrompter(),
      deferKeyboardInteractive: () => true,
      onPasswordRefused: () => {
        if (host.isCurrentAttempt()) {
          host.markCachedPasswordRefused()
        }
      }
    }
  )
  if (host.hasCredentialPrompter() && didHostRefusePassword(config)) {
    host.markCachedPasswordRefused()
  }
  const unencryptedError = await connectOrContinue(unencryptedConfig)
  if (!unencryptedError) {
    return true
  }
  if (!isAgentFallbackError(unencryptedError)) {
    host.killProxyIfCurrent()
    throw unencryptedError
  }
  state.lastKeyConfig = unencryptedConfig
  state.offeredKeyboardInteractive ||= didOfferKeyboardInteractive(unencryptedConfig)
  state.authError = unencryptedError
  state.hostStoppedPublicKey =
    didHostAcceptFirstFactor(unencryptedConfig) || !mayHostAcceptPublicKey(unencryptedConfig)
  return false
}

function selectRemainingEncryptedKeys(
  allEncryptedKeys: PrivateKeyFile[],
  sourceConfig: ConnectConfig,
  authError: Error,
  agentWithExplicitKey: boolean
): PrivateKeyFile[] {
  if (agentWithExplicitKey || isPassphraseError(authError)) {
    return allEncryptedKeys
  }
  const sourcePassphrase =
    typeof sourceConfig.passphrase === 'string' ? sourceConfig.passphrase : undefined
  if (!sourcePassphrase) {
    return allEncryptedKeys
  }
  return allEncryptedKeys.filter((key) => !canUnlockPrivateKey(key.contents, sourcePassphrase))
}

function classifyHeldBackMode(
  context: HeldBackKeysContext,
  sourceConfig: ConnectConfig
): 'none' | 'agent' | 'unfinished' | 'pre-dial-cached' {
  const { host, config, authError } = context
  if (didHostAcceptFirstFactor(sourceConfig)) {
    return 'none'
  }
  const methodConfig = didHostListAuthMethods(sourceConfig)
    ? sourceConfig
    : (context.discoveredConfig ?? sourceConfig)
  if (
    sourceConfig.privateKey &&
    getPassphrasePrivateKeyPath(sourceConfig) &&
    isPassphraseError(authError) &&
    host.cachedPassphrase() &&
    mayHostAcceptPublicKey(methodConfig)
  ) {
    return 'pre-dial-cached'
  }
  if (!isAgentFallbackError(authError) || !doesHostStillListPublicKey(sourceConfig)) {
    return 'none'
  }
  if (config.agent && config.privateKey) {
    return 'agent'
  }
  if (
    sourceConfig.privateKey &&
    didHostListAuthMethods(sourceConfig) &&
    getPassphrasePrivateKeyPath(sourceConfig)
  ) {
    return 'unfinished'
  }
  return 'none'
}

/**
 * Tries identity files held back from an agent-enabled explicit-key dial (unencrypted default-path
 * keys first, then deferred encrypted keys) without re-sending already-rejected keys.
 */
export async function connectWithHeldBackKeys(
  context: HeldBackKeysContext
): Promise<HeldBackKeysOutcome> {
  const { host, resolved, skippedIdentityFiles, authError } = context
  const sourceConfig = context.sourceConfig ?? context.config
  const mode = classifyHeldBackMode(context, sourceConfig)
  if (mode === 'none') {
    return {
      connected: false,
      authError,
      offeredKeyboardInteractive: false,
      passphraseHandled: false
    }
  }
  const state: EncryptedKeysRunState = {
    authError,
    offeredKeyboardInteractive: false,
    passphraseHandled: false,
    hostStoppedPublicKey: false
  }
  const agentWithExplicitKey = mode === 'agent'

  if (agentWithExplicitKey && (await tryUnencryptedHeldBackKeys(context, state))) {
    return { connected: true }
  }
  if (!state.hostStoppedPublicKey) {
    const allEncryptedKeys = await readHeldBackEncryptedKeys(host.target, resolved)
    if (!host.isCurrentAttempt()) {
      throw createCancelledConnectAttemptError()
    }
    const encryptedKeys = selectRemainingEncryptedKeys(
      allEncryptedKeys,
      sourceConfig,
      authError,
      agentWithExplicitKey
    )
    if (encryptedKeys.length > 0) {
      const initialCachedPassphrase = host.cachedPassphrase()
      const { cachedMatches, remainingKeys } = partitionByCachedPassphrase(
        encryptedKeys,
        initialCachedPassphrase
      )
      if (mode === 'pre-dial-cached' && cachedMatches.length === 0) {
        return {
          connected: false,
          authError,
          offeredKeyboardInteractive: false,
          passphraseHandled: false
        }
      }
      if (initialCachedPassphrase && cachedMatches.length === 0) {
        host.setCachedPassphrase(null)
      }
      if (
        initialCachedPassphrase &&
        (await tryCachedEncryptedKeys(
          context,
          state,
          cachedMatches,
          initialCachedPassphrase,
          remainingKeys.length > 0 && host.hasCredentialPrompter()
        ))
      ) {
        return { connected: true }
      }
      if (!state.hostStoppedPublicKey && remainingKeys.length > 0) {
        // Try Kerberos before interactive passphrase prompts when an agent error bypassed the earlier probe.
        if (await probeReactiveGssapiBeforePrompt(context)) {
          return { connected: true }
        }
        if (host.hasCredentialPrompter()) {
          if (await promptRemainingEncryptedKeys(context, state, remainingKeys)) {
            return { connected: true }
          }
        } else if (initialCachedPassphrase && cachedMatches.length === 0) {
          for (const key of remainingKeys) {
            skippedIdentityFiles?.set(key.path, 'it could not be unlocked')
          }
        }
      }
    }
  }

  return {
    connected: false,
    authError: state.authError,
    credentialRetryConfig: state.lastKeyConfig,
    offeredKeyboardInteractive: state.offeredKeyboardInteractive,
    passphraseHandled: state.passphraseHandled
  }
}
