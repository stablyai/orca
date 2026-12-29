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
  doesHostStillListPublicKey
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

function mayHostAcceptPublicKey(config: ConnectConfig): boolean {
  return !didHostListAuthMethods(config) || doesHostStillListPublicKey(config)
}

function buildHeldBackKeyConfig(
  buildKeylessConfig: () => ConnectConfig,
  config: ConnectConfig,
  keys: PrivateKeyFile[],
  options: {
    passphraseKeyPath?: string
    tryKeyboard?: boolean
    deferKeyboardInteractive?: () => boolean
  } = {}
): ConnectConfig {
  const keyConfig = buildKeylessConfig()
  keyConfig.tryKeyboard = options.tryKeyboard ?? false
  // The agent is here for forwarding only; its sign-in already failed.
  keyConfig.agent = config.agent
  keyConfig.agentForward = config.agentForward
  configurePrivateKeyAuthentication(keyConfig, keys, options.passphraseKeyPath, {
    offerAgent: false,
    passwordAfterKey: didHostRefusePassword(config) ? undefined : config.password,
    deferKeyboardInteractive: options.deferKeyboardInteractive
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
  const tryKeyboard = host.hasCredentialPrompter()
  const deferChallenge =
    hasMoreKeys || didOfferKeyboardInteractive(config) || state.offeredKeyboardInteractive
  const keyConfig = buildHeldBackKeyConfig(buildKeylessConfig, config, [key], {
    passphraseKeyPath: key.path,
    tryKeyboard,
    deferKeyboardInteractive: () => deferChallenge
  })
  keyConfig.passphrase = passphrase
  if (tryKeyboard && !deferChallenge && didHostRefusePassword(config)) {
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
  const unencryptedConfig = buildHeldBackKeyConfig(buildKeylessConfig, config, unencryptedKeys)
  const unencryptedError = await connectOrContinue(unencryptedConfig)
  if (!unencryptedError) {
    return true
  }
  if (!isAgentFallbackError(unencryptedError)) {
    host.killProxyIfCurrent()
    throw unencryptedError
  }
  state.lastKeyConfig = unencryptedConfig
  state.authError = unencryptedError
  state.hostStoppedPublicKey =
    didHostAcceptFirstFactor(unencryptedConfig) || !mayHostAcceptPublicKey(unencryptedConfig)
  return false
}

/**
 * Tries identity files held back from an agent-enabled explicit-key dial (unencrypted default-path
 * keys first, then deferred encrypted keys) without re-sending already-rejected keys.
 */
export async function connectWithHeldBackKeys(
  context: HeldBackKeysContext
): Promise<HeldBackKeysOutcome> {
  const { host, config, resolved, skippedIdentityFiles, authError } = context
  const state: EncryptedKeysRunState = {
    authError,
    offeredKeyboardInteractive: false,
    passphraseHandled: false,
    hostStoppedPublicKey: false
  }
  if (
    !config.agent ||
    !config.privateKey ||
    !isAgentFallbackError(authError) ||
    !doesHostStillListPublicKey(config) ||
    didHostAcceptFirstFactor(config)
  ) {
    return {
      connected: false,
      authError,
      offeredKeyboardInteractive: false,
      passphraseHandled: false
    }
  }

  if (await tryUnencryptedHeldBackKeys(context, state)) {
    return { connected: true }
  }
  if (!state.hostStoppedPublicKey) {
    const encryptedKeys = await readHeldBackEncryptedKeys(host.target, resolved)
    if (!host.isCurrentAttempt()) {
      throw createCancelledConnectAttemptError()
    }
    if (encryptedKeys.length > 0) {
      const initialCachedPassphrase = host.cachedPassphrase()
      const { cachedMatches, remainingKeys } = partitionByCachedPassphrase(
        encryptedKeys,
        initialCachedPassphrase
      )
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
