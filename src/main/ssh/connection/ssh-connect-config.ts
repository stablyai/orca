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
  includePrivateKey?: boolean
  /** Collects identity files this config could not use, for the attempt's final error. */
  skippedIdentityFiles?: SkippedIdentityFiles
  /** OpenSSH certificate identities should precede an alternative first-factor challenge. */
  deferKeyboardInteractiveForCertificate?: () => Promise<boolean>
}

function buildEndpointConfig(target: SshTarget, resolved: SshResolvedConfig | null): ConnectConfig {
  const endpoint = resolveEffectiveSshEndpoint(target, resolved)
  return {
    host: endpoint.host,
    port: endpoint.port,
    username: endpoint.username,
    readyTimeout: CONNECT_TIMEOUT_MS,
    keepaliveInterval: 15_000,
    // Allow RFC4256 keyboard-interactive challenges, including MFA after partial password success.
    tryKeyboard: true
  }
}

/** No agent, key files, or filesystem probing: recover only the host's challenge. */
export function buildKeyboardInteractiveConnectConfig(
  target: SshTarget,
  resolved: SshResolvedConfig | null
): ConnectConfig {
  const config = buildEndpointConfig(target, resolved)
  configurePrivateKeyAuthentication(config, [])
  return config
}

// ssh2 parses privateKey before agent auth; defer encrypted keys until the post-agent passphrase path.
export function buildConnectConfig(
  target: SshTarget,
  resolved: SshResolvedConfig | null,
  options: BuildConnectConfigOptions = {}
): ConnectConfig {
  const config = buildEndpointConfig(target, resolved)

  const shouldIncludeAgent = options.includeAgent ?? true
  const agentSocket = shouldIncludeAgent ? resolveAgentSocket(target, resolved) : undefined
  const agent = agentSocket ? resolveAgentConfigValue(agentSocket, target, resolved) : undefined

  if (agent) {
    config.agent = agent
  }

  if (agent && resolved?.forwardAgent) {
    config.agentForward = true
  }

  const keys =
    (options.includePrivateKey ?? !agent)
      ? resolvePrivateKeys(target, resolved, options.skippedIdentityFiles)
      : resolveUnencryptedExplicitPrivateKeys(target, resolved, options.skippedIdentityFiles)
  let deferralDecision: boolean | undefined
  configurePrivateKeyAuthentication(config, keys, findEncryptedPrivateKeyPath(keys), {
    // Read deferred keys/certificates only when the server still offers both first factors.
    deferKeyboardInteractive:
      keys.length === 0 || options.deferKeyboardInteractiveForCertificate
        ? () => {
            if (keys.length === 0 && deferralDecision === undefined) {
              const deferredKeys = resolvePrivateKeys(target, resolved)
              deferralDecision =
                deferredKeys.length === 1 && isUnencryptedPrivateKey(deferredKeys[0].contents)
            }
            return deferralDecision || options.deferKeyboardInteractiveForCertificate?.() || false
          }
        : undefined
  })

  return config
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
  // Config aliases persist default22 even when Include/wildcard rules resolve a different port.
  if (target.configHost && target.port === 22 && resolved?.port) {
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
