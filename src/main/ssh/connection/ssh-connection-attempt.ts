import type { ConnectConfig, Prompt } from 'ssh2'
import { isOpenSshConfigBackedTarget } from '../system-transport/system-ssh-args'
import { buildConnectConfig, resolveEffectiveSshEndpoint } from './ssh-connect-config'
import {
  withSkippedIdentityFileDetail,
  type SkippedIdentityFiles
} from '../authentication/ssh-auth-resolution'
import { collectKeyboardInteractiveResponses } from '../authentication/ssh-keyboard-interactive'
import { resolveEffectiveProxy, spawnProxyCommand } from '../system-transport/ssh-proxy-command'
import { resolveWithSshG, type SshResolvedConfig } from '../config/ssh-g-config-resolution'
import { createCancelledConnectAttemptError } from './reconnect/ssh-connect-attempt-cancellation'
import {
  findPostQuantumIdentityKeyType,
  requiresSystemSshForSecurityKey,
  shouldUseSystemSshTransport
} from '../system-transport/ssh-transport-selection'
import {
  findSystemSshForKeyType,
  findSystemSshForSecurityKey
} from '../system-transport/system-ssh-binary'
import {
  installSsh2HostKeyVerification,
  readHostKeyTrustSources,
  type HostKeyTrustSources
} from '../host-keys/ssh2-host-key-verification'
import { pinSystemSshHostKey } from '../host-keys/system-ssh-host-key-pin'
import { runSsh2Handshake } from '../authentication/ssh2-handshake'
import {
  recoverFailedSsh2Attempt,
  type Ssh2CredentialFallbackHost
} from '../authentication/ssh2-credential-fallback'
import { SshConnectionSystemTransport } from './ssh-connection-system-transport'

const SSH_KEYBOARD_INTERACTIVE_MAX_PROMPTS = 8

export abstract class SshConnectionAttempt extends SshConnectionSystemTransport {
  // Why: callers claim the generation so their catch can tell their own failure from a superseded one.
  private async answerKeyboardInteractive(
    hostDetail: string,
    name: string,
    instructions: string,
    prompts: Prompt[],
    connectGeneration: number,
    onPromptStart: () => void
  ): Promise<string[] | null> {
    if (prompts.length === 0 || prompts.length > SSH_KEYBOARD_INTERACTIVE_MAX_PROMPTS) {
      return null
    }
    const heading = [name.trim(), instructions.trim()].filter(Boolean).join('\n')
    const isCurrent = (): boolean => !this.disposed && connectGeneration === this.connectGeneration
    const responses = await collectKeyboardInteractiveResponses(
      {
        targetId: this.target.id,
        hostDetail,
        // Preserve a missing prompter as a capability gap, not a cancellation.
        requestCredential: this.callbacks.onCredentialRequest
          ? async (_targetId, kind, detail, echo) =>
              (await this.requestCredential(kind, detail, connectGeneration, echo)) ?? null
          : undefined,
        getCachedPassword: () => this.cachedPassword,
        setCachedPassword: (value) => {
          if (isCurrent()) {
            this.cachedPassword = value
            this.signInVerified = false
          }
        },
        markCachedPasswordRejected: () => {
          if (isCurrent()) {
            this.signInVerified = false
          }
        },
        markCancelled: () => {
          // A stale prompt must not cancel the current attempt.
          if (isCurrent()) {
            this.keyboardInteractiveCancelled = true
          }
        },
        isCancelled: () => !isCurrent() || this.keyboardInteractiveCancelled,
        state: this.keyboardInteractivePasswordState
      },
      heading,
      prompts,
      onPromptStart
    )
    return isCurrent() ? responses : null
  }

  protected async attemptConnect(connectGeneration = ++this.connectGeneration): Promise<void> {
    this.credentialAbortController.abort()
    this.credentialAbortController = new AbortController()
    const { signal } = this.credentialAbortController
    this.setState('connecting')
    this.killProxy()
    this.ssh2AgentForwardEnabled = false
    this.keyboardInteractiveCancelled = false
    this.keyboardInteractivePasswordState = {
      passwordAutoAnswered: false,
      unprovenNewPassword: null
    }

    const resolved = await resolveWithSshG(this.target.configHost || this.target.label).catch(
      () => null
    )
    if (!this.isCurrentConnectAttempt(connectGeneration)) {
      throw createCancelledConnectAttemptError()
    }
    this.hostKeyResolvedConfig = resolved
    const usesConfiguredSystemTransport = shouldUseSystemSshTransport(this.target, resolved)
    const requiresSecurityKeyTransport = await requiresSystemSshForSecurityKey(
      this.target,
      resolved,
      signal
    )
    const postQuantumKeyType = requiresSecurityKeyTransport
      ? null
      : await findPostQuantumIdentityKeyType(this.target, resolved, signal)
    const postQuantumSshPath = postQuantumKeyType
      ? await findSystemSshForKeyType(postQuantumKeyType, signal)
      : null
    if (!this.isCurrentConnectAttempt(connectGeneration)) {
      throw createCancelledConnectAttemptError()
    }
    if (usesConfiguredSystemTransport || requiresSecurityKeyTransport || postQuantumSshPath) {
      const identitySshPath = requiresSecurityKeyTransport
        ? await findSystemSshForSecurityKey({ host: this.target.configHost || this.target.host })
        : postQuantumSshPath
      // Without the key type this host would dial ssh2, which enforces Orca's stored host key.
      const hostKeyPinFiles =
        postQuantumSshPath && !usesConfiguredSystemTransport
          ? await pinSystemSshHostKey(resolveEffectiveSshEndpoint(this.target, resolved), resolved)
          : null
      if (!this.isCurrentConnectAttempt(connectGeneration)) {
        throw createCancelledConnectAttemptError()
      }
      await this.doSystemSshProbeWithControlMasterRetry(
        connectGeneration,
        resolved,
        false,
        identitySshPath,
        hostKeyPinFiles
      )
      return
    }
    // ssh2 lacks GSSAPI; config-backed Kerberos hosts try OpenSSH SSO before credential fallback.
    if (
      isOpenSshConfigBackedTarget(this.target) && resolved
        ? resolved.gssapiAuthentication === true
        : this.target.gssapiAuthentication === true
    ) {
      try {
        await this.doSystemSshProbeWithControlMasterRetry(connectGeneration, resolved, true)
        return
      } catch (probeErr) {
        if (!this.isCurrentConnectAttempt(connectGeneration)) {
          throw probeErr
        }
      }
    }
    // Clear failed system transport after synchronous spawn throws so exec/SFTP cannot keep routing through it.
    this.resetSystemTransport()

    const skippedIdentityFiles: SkippedIdentityFiles = new Map()
    const config = buildConnectConfig(this.target, resolved, { skippedIdentityFiles })

    // ssh2 needs resolved ProxyCommand/ProxyJump spawned as config.sock.
    const effectiveProxy = resolveEffectiveProxy(this.target, resolved)
    if (effectiveProxy) {
      const proxy = spawnProxyCommand(effectiveProxy, config.host!, config.port!, config.username!)
      this.proxyProcess = proxy.process
      config.sock = proxy.sock
    }

    if (this.cachedPassphrase) {
      config.passphrase = this.cachedPassphrase
    }
    if (this.cachedPassword) {
      config.password = this.cachedPassword
    }

    try {
      await this.doSsh2Connect(config, connectGeneration)
    } catch (err) {
      await recoverFailedSsh2Attempt(
        err,
        { config, resolved, effectiveProxy, skippedIdentityFiles },
        this.credentialFallbackHost(connectGeneration)
      ).catch((finalErr: unknown) => {
        throw withSkippedIdentityFileDetail(finalErr, skippedIdentityFiles)
      })
    }
  }

  private credentialFallbackHost(connectGeneration: number): Ssh2CredentialFallbackHost {
    return {
      target: this.target,
      hasCredentialPrompter: () => Boolean(this.callbacks.onCredentialRequest),
      cachedPassphrase: () => this.cachedPassphrase,
      cachedPassword: () => this.cachedPassword,
      setCachedPassphrase: (value) => {
        this.cachedPassphrase = value
        this.signInVerified = false
      },
      setCachedPassword: (value) => {
        this.cachedPassword = value
        this.signInVerified = false
      },
      isKeyboardInteractiveCancelled: () => this.keyboardInteractiveCancelled,
      isCurrentAttempt: () => this.isCurrentConnectAttempt(connectGeneration),
      connect: (config) => this.doSsh2Connect(config, connectGeneration),
      respawnProxy: (config, proxy) => this.respawnProxy(config, proxy, connectGeneration),
      killProxyIfCurrent: () => this.killProxyIfCurrent(connectGeneration),
      isPinnedByOrcaHostKeyStore: () => this.orcaStorePinnedGeneration === connectGeneration,
      probeSystemSsh: (resolved, gssapiOnly) =>
        this.doSystemSshProbeWithControlMasterRetry(connectGeneration, resolved, gssapiOnly),
      resetSystemTransportIfCurrent: () => this.resetSystemTransportIfCurrent(connectGeneration),
      requestCredential: (kind, detail) => this.requestCredential(kind, detail, connectGeneration)
    }
  }

  /** Reads known_hosts, our store and the site policy once per connect attempt. */
  private loadHostKeyTrustSources(
    connectGeneration: number,
    hostKeyResolved: SshResolvedConfig | null,
    sshGSuppressedSiteConfig: boolean
  ): Promise<HostKeyTrustSources> {
    if (this.hostKeyTrustSources?.generation === connectGeneration) {
      return this.hostKeyTrustSources.sources
    }
    const sources = readHostKeyTrustSources(hostKeyResolved, sshGSuppressedSiteConfig)
    this.hostKeyTrustSources = { generation: connectGeneration, sources }
    return sources
  }

  private async doSsh2Connect(config: ConnectConfig, connectGeneration: number): Promise<void> {
    const hostKeyResolved = this.hostKeyResolvedConfig
    const isCurrentAttempt = (): boolean => this.isCurrentConnectAttempt(connectGeneration)
    const verdict = await installSsh2HostKeyVerification(config, {
      target: this.target,
      hostKeyResolved,
      loadTrustSources: (sshGSuppressedSiteConfig) =>
        this.loadHostKeyTrustSources(connectGeneration, hostKeyResolved, sshGSuppressedSiteConfig),
      isCurrentAttempt,
      onAcceptedFingerprint: (fingerprint) => {
        this.hostKeyFingerprint = fingerprint
      }
    })
    if (verdict.pinnedByOrcaStore && isCurrentAttempt()) {
      this.orcaStorePinnedGeneration = connectGeneration
    }
    if (isCurrentAttempt()) {
      // The handshake that asked for it failed, so the host never accepted it.
      this.keyboardInteractivePasswordState.unprovenNewPassword = null
    }
    return runSsh2Handshake(config, {
      label: this.target.label,
      pendingClients: this.pendingSsh2Clients,
      isCurrentAttempt,
      isNewestGeneration: () => connectGeneration === this.connectGeneration,
      isDisposed: () => this.disposed,
      isKeyboardInteractiveCancelled: () => this.keyboardInteractiveCancelled,
      answerKeyboardInteractive: (hostDetail, name, instructions, prompts, onPromptStart) =>
        this.answerKeyboardInteractive(
          hostDetail,
          name,
          instructions,
          prompts,
          connectGeneration,
          onPromptStart
        ),
      hostKeyRejection: () => verdict.rejection,
      adoptClient: (client) => {
        this.client = client
        this.ssh2AgentForwardEnabled = Boolean(config.agentForward)
        this.proxyProcess = null
        this.setupDisconnectHandler(client)
      },
      onConnected: () => {
        const { unprovenNewPassword } = this.keyboardInteractivePasswordState
        if (unprovenNewPassword) {
          this.cachedPassword = unprovenNewPassword
        }
        this.setState('connected')
      }
    })
  }
}
