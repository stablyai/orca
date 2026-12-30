import type { ConnectConfig } from 'ssh2'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import type { SshResolvedConfig } from '../config/ssh-g-config-resolution'
import {
  findEncryptedPrivateKeyPath,
  isUnencryptedPrivateKey,
  resolveAgentConfigValue,
  resolveAgentSocket,
  resolvePrivateKeys,
  resolveUnencryptedExplicitPrivateKeys,
  type SkippedIdentityFiles
} from '../authentication/ssh-auth-resolution'
import { configurePrivateKeyAuthentication } from '../authentication/ssh-private-key-authentication'
import { isOpenSshConfigBackedTarget } from '../system-transport/system-ssh-args'
import { CONNECT_TIMEOUT_MS } from './ssh-connection-timing'

export type BuildConnectConfigOptions = {
  includeAgent?: boolean
  /** Keep the agent socket for forwarding without offering it for authentication. */
  offerAgent?: boolean
  includePrivateKey?: boolean
  /** No agent and no key: only the host's keyboard-interactive challenge (and a cached password). */
  keyboardInteractiveOnly?: boolean
  /** Collects identity files this config could not use, for the attempt's final error. */
  skippedIdentityFiles?: SkippedIdentityFiles
  /** Invoked when the host refuses a password before advancing to keyboard-interactive. */
  onPasswordRefused?: () => void
}

// ssh2 parses privateKey before agent auth; defer encrypted keys until the post-agent passphrase path.
export function buildConnectConfig(
  target: SshTarget,
  resolved: SshResolvedConfig | null,
  options: BuildConnectConfigOptions = {}
): ConnectConfig {
  const endpoint = resolveEffectiveSshEndpoint(target, resolved)

  const config: Record<string, unknown> = {
    host: endpoint.host,
    port: endpoint.port,
    username: endpoint.username,
    readyTimeout: CONNECT_TIMEOUT_MS,
    keepaliveInterval: 15_000,
    // Allow RFC4256 keyboard-interactive challenges, including MFA after partial password success.
    tryKeyboard: true
  }

  const shouldIncludeAgent = !options.keyboardInteractiveOnly && (options.includeAgent ?? true)
  const agentSocket = shouldIncludeAgent ? resolveAgentSocket(target, resolved) : undefined
  const agent = agentSocket ? resolveAgentConfigValue(agentSocket, target, resolved) : undefined

  if (agent) {
    config.agent = agent
  }

  if (agent && resolved?.forwardAgent) {
    config.agentForward = true
  }

  const keys = options.keyboardInteractiveOnly
    ? []
    : (options.includePrivateKey ?? !agent)
      ? resolvePrivateKeys(target, resolved, options.skippedIdentityFiles)
      : resolveUnencryptedExplicitPrivateKeys(target, resolved, options.skippedIdentityFiles)
  let deferralDecision: boolean | undefined
  configurePrivateKeyAuthentication(
    config as ConnectConfig,
    keys,
    findEncryptedPrivateKeyPath(keys),
    {
      offerAgent: options.offerAgent ?? true,
      onPasswordRefused: options.onPasswordRefused,
      // Defer the host challenge only for one usable unencrypted post-agent key; multiple attempts risk MaxAuthTries. Read deferred files lazily only after agent failure.
      deferKeyboardInteractive:
        keys.length === 0 && !options.keyboardInteractiveOnly
          ? () => {
              if (deferralDecision === undefined) {
                const deferredKeys = resolvePrivateKeys(target, resolved)
                deferralDecision =
                  deferredKeys.length === 1 && isUnencryptedPrivateKey(deferredKeys[0].contents)
              }
              return deferralDecision
            }
          : undefined
    }
  )

  return config as ConnectConfig
}

/** Where a target connects once its stored fields are merged with `ssh -G`. */
export function resolveEffectiveSshEndpoint(
  target: SshTarget,
  resolved: SshResolvedConfig | null
): { host: string; port: number; username: string } {
  return {
    host: resolveEffectiveHost(target, resolved),
    port: resolveEffectivePort(target, resolved),
    username:
      isOpenSshConfigBackedTarget(target) && resolved
        ? (resolved.user ?? target.username)
        : target.username || resolved?.user || ''
  }
}

function resolveEffectiveHost(target: SshTarget, resolved: SshResolvedConfig | null): string {
  if (isOpenSshConfigBackedTarget(target) && resolved?.hostname) {
    return resolved.hostname
  }
  if (shouldUseResolvedEndpoint(target, resolved)) {
    return resolved!.hostname
  }
  return target.host || resolved?.hostname || target.label
}

function resolveEffectivePort(target: SshTarget, resolved: SshResolvedConfig | null): number {
  if (isOpenSshConfigBackedTarget(target) && resolved) {
    return resolved.port || target.port || 22
  }
  // An unedited default can stand for a Port set by Include or a wildcard.
  if (target.configHost && target.port === 22 && !target.portPinned && resolved?.port) {
    return resolved.port
  }
  return target.port || resolved?.port || 22
}

function shouldUseResolvedEndpoint(target: SshTarget, resolved: SshResolvedConfig | null): boolean {
  if (!target.configHost || !resolved?.hostname) {
    return false
  }
  const host = target.host.trim()
  return host === '' || host === target.configHost || host === target.label
}
