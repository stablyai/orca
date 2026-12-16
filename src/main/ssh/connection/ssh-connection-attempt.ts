import type { ConnectConfig, Prompt } from 'ssh2'
import { isOpenSshConfigBackedTarget } from '../system-transport/system-ssh-args'
import { buildConnectConfig } from './ssh-connect-config'
import {
  withSkippedIdentityFileDetail,
  type SkippedIdentityFiles
} from '../authentication/ssh-auth-resolution'
import type { SshCredentialKind } from './ssh-connection-callbacks'
import { collectKeyboardInteractiveResponses } from '../authentication/ssh-keyboard-interactive'
import { resolveEffectiveProxy, spawnProxyCommand } from '../system-transport/ssh-proxy-command'
import { resolveWithSshG, type SshResolvedConfig } from '../config/ssh-g-config-resolution'
import { createCancelledConnectAttemptError } from './reconnect/ssh-connect-attempt-cancellation'
import {
  requiresSystemSshForSecurityKey,
  shouldUseSystemSshTransport
} from '../system-transport/ssh-transport-selection'
import {
  installSsh2HostKeyVerification,
  readHostKeyTrustSources,
  type HostKeyTrustSources
} from '../host-keys/ssh2-host-key-verification'
import { runSsh2Handshake } from '../authentication/ssh2-handshake'
import {
  recoverFailedSsh2Attempt,
  type Ssh2CredentialFallbackHost
} from '../authentication/ssh2-credential-fallback'
import { SshConnectionSystemTransport } from './ssh-connection-system-transport'
import { requiresSystemSshForCertificate } from '../system-transport/ssh-certificate-transport'

const SSH_KEYBOARD_INTERACTIVE_MAX_PROMPTS = 8

export abstract class SshConnectionAttempt extends SshConnectionSystemTransport {
  // Why: callers claim the generation so their catch can tell their own failure from a superseded one.
  /** Gate every credential rung by generation: stale verifier denials are deliberately unrecorded, so error shape cannot prevent orphan prompts. Undefined falls through to the original failure. */
  private async requestCredential(
    kind: SshCredentialKind,
    detail: string,
    connectGeneration: number,
    echo?: boolean
  ): Promise<string | null | undefined> {
    if (!this.isCurrentConnectAttempt(connectGeneration)) {
      return undefined
    }
    this.openCredentialPrompts += 1
    try {
      return await this.callbacks.onCredentialRequest?.(
        this.target.id,
        kind,
        detail,
        echo,
        this.credentialAbortController.signal
      )
    } finally {
      this.openCredentialPrompts -= 1
    }
  }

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
    this.setState('connecting')
    this.killProxy()
    this.ssh2AgentForwardEnabled = false
    this.keyboardInteractiveCancelled = false
    this.certificateAuthenticationFailure = null
    this.keyboardInteractivePasswordState = { passwordAutoAnswered: false }

    const resolved = await resolveWithSshG(this.target.configHost || this.target.label).catch(
      () => null
    )
    this.hostKeyResolvedConfig = resolved
    const usesConfiguredSystemTransport = shouldUseSystemSshTransport(this.target, resolved)
    const requiresSecurityKeyTransport = usesConfiguredSystemTransport
      ? false
      : await requiresSystemSshForSecurityKey(this.target, resolved)
    if (!this.isCurrentConnectAttempt(connectGeneration)) {
      throw createCancelledConnectAttemptError()
    }
    if (usesConfiguredSystemTransport || requiresSecurityKeyTransport) {
      await this.doSystemSshProbeWithControlMasterRetry(connectGeneration, resolved)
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
    let certificateAvailable: Promise<boolean> | undefined
    const deferKeyboardInteractiveForCertificate = (): Promise<boolean> =>
      (certificateAvailable ??= requiresSystemSshForCertificate(this.target, resolved))
    const config = buildConnectConfig(this.target, resolved, {
      skippedIdentityFiles,
      deferKeyboardInteractiveForCertificate
    })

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
      if (await this.tryCertificateTransport(err, config, resolved, connectGeneration)) {
        return
      }
      await recoverFailedSsh2Attempt(
        err,
        {
          config,
          resolved,
          effectiveProxy,
          skippedIdentityFiles,
          deferKeyboardInteractiveForCertificate
        },
        this.credentialFallbackHost(connectGeneration, resolved)
      ).catch((finalErr: unknown) => {
        throw withSkippedIdentityFileDetail(
          this.isCurrentConnectAttempt(connectGeneration)
            ? this.withCertificateAuthenticationDetail(finalErr)
            : finalErr,
          skippedIdentityFiles
        )
      })
    }
  }

  private credentialFallbackHost(
    connectGeneration: number,
    resolved: SshResolvedConfig | null
  ): Ssh2CredentialFallbackHost {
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
      connect: async (config) => {
        try {
          await this.doSsh2Connect(config, connectGeneration)
        } catch (error) {
          if (!(await this.tryCertificateTransport(error, config, resolved, connectGeneration))) {
            throw error
          }
        }
      },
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
      },
      onAcceptedKey: (key) => {
        this.verifiedHostKey = { generation: connectGeneration, key: Buffer.from(key) }
      }
    })
    if (verdict.pinnedByOrcaStore && isCurrentAttempt()) {
      this.orcaStorePinnedGeneration = connectGeneration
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
      onConnected: () => this.setState('connected')
    })
  }
}
