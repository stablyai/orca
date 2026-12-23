import type { ChildProcess } from 'node:child_process'
import type { Client as SshClient, ClientChannel } from 'ssh2'
import type {
  SshTarget,
  SshConnectionState,
  SshConnectionStatus
} from '../../../shared/remote-runtime/ssh/ssh-types'
import {
  getOrcaControlSocketPath,
  hasPersistentUserConfiguredControlMaster,
  type SystemSshBuildArgsOptions
} from '../system-transport/system-ssh-args'
import type { SystemSshAskpassBridge } from '../system-transport/system-ssh-askpass'
import type { SystemSshLoopbackRoute } from '../system-transport/forwarding/system-ssh-loopback-route'
import { createSshOperationAbortError } from './ssh-exec-options'
import type { SshConnectionCallbacks } from './ssh-connection-callbacks'
import type { SshResolvedConfig } from '../config/ssh-g-config-resolution'
import { mayUserSshConfigClaimAlias } from '../config/ssh-config-alias-claim'
import type { SshSessionChannelHost } from './channels/ssh-connection-session-channels'
import {
  SshConnectionReconnector,
  type SshConnectionReconnectHost
} from './reconnect/ssh-connection-reconnect'
import type { KeyboardInteractiveSession } from '../authentication/ssh-keyboard-interactive'
import type { HostKeyTrustSources } from '../host-keys/ssh2-host-key-verification'

/** The sign-in a connection holds in memory, handed to the connection that replaces it. */
export type SshCachedCredentials = { password: string | null; passphrase: string | null }

export abstract class SshConnectionBase {
  protected client: SshClient | null = null
  protected proxyProcess: ChildProcess | null = null
  protected systemCommandChannels = new Set<ClientChannel>()
  protected systemOperationAbortController = new AbortController()
  protected systemSshResolvedConfig: SshResolvedConfig | null = null
  /** Set by attemptConnect so doSsh2Connect can build a verifier without threading it through. */
  protected hostKeyResolvedConfig: SshResolvedConfig | null = null
  /** Read trust sources once per connect generation, not each credential rung. Generation keys prevent superseded attempts sharing evidence with replacements. */
  protected hostKeyTrustSources: {
    generation: number
    sources: Promise<HostKeyTrustSources>
  } | null = null
  /** Generation whose ssh2 attempt found an Orca-stored key for this endpoint. */
  protected orcaStorePinnedGeneration: number | null = null
  protected systemSshControlMasterDisabledForSession = false
  protected systemSshGssapiOnlyForSession = false
  protected systemSshPath: string | null = null
  protected systemSshHostKeyPinFiles: readonly string[] | null = null
  protected systemSshAskpassBridge: SystemSshAskpassBridge | null = null
  protected systemSshLoopbackRoute: SystemSshLoopbackRoute | null = null
  protected systemSshLoopbackRouteStartingGeneration: number | null = null
  protected systemSshLoopbackRouteAbortController: AbortController | null = null
  protected useSystemSshTransport = false
  protected ssh2AgentForwardEnabled = false
  protected credentialAbortController = new AbortController()
  protected readonly pendingSsh2Clients = new Set<SshClient>()
  private state: SshConnectionState
  protected callbacks: SshConnectionCallbacks
  protected target: SshTarget
  protected readonly reconnector: SshConnectionReconnector
  protected disposed = false
  protected cachedPassphrase: string | null = null
  protected cachedPassword: string | null = null
  // Only a sign-in the host accepted may be handed on; a typed or re-asked one is unproven until then.
  protected signInVerified = false
  protected keyboardInteractiveCancelled = false
  protected openCredentialPrompts = 0
  // A rejected cached password must reach the user on the next round.
  protected keyboardInteractivePasswordState: KeyboardInteractiveSession['state'] = {
    passwordAutoAnswered: false,
    unprovenNewPassword: null
  }
  protected hostKeyFingerprint: string | undefined
  protected connectGeneration = 0

  constructor(
    target: SshTarget,
    callbacks: SshConnectionCallbacks,
    credentials?: SshCachedCredentials
  ) {
    this.target = target
    this.callbacks = callbacks
    this.cachedPassword = credentials?.password ?? null
    this.cachedPassphrase = credentials?.passphrase ?? null
    this.signInVerified = credentials !== undefined
    this.reconnector = new SshConnectionReconnector(this.reconnectHost())
    this.state = {
      targetId: target.id,
      status: 'disconnected',
      error: null,
      reconnectAttempt: 0,
      supportsFolderDownload: false
    }
  }

  getState(): SshConnectionState {
    return { ...this.state }
  }
  /** True once disconnect() ran: this session is over, and a new connect makes a new connection. */
  isDisposed(): boolean {
    return this.disposed
  }
  getConnectGeneration(): number {
    return this.connectGeneration
  }
  getClient(): SshClient | null {
    return this.client
  }
  /** Work after disconnect() fails with the operation abort error. */
  private assertNotDisposed(): void {
    if (this.disposed) {
      throw createSshOperationAbortError()
    }
  }
  protected async runAdmitted<T>(operation: () => Promise<T>): Promise<T> {
    this.assertNotDisposed()
    return operation()
  }
  usesSystemSshTransport(): boolean {
    return this.useSystemSshTransport
  }
  canRunConcurrentExecCommands(): boolean {
    if (!this.useSystemSshTransport) {
      return true
    }
    return getOrcaControlSocketPath(this.target, this.controlMasterOptions()) !== null
  }
  private controlMasterOptions(): SystemSshBuildArgsOptions {
    return {
      resolvedConfig: this.systemSshResolvedConfig ?? undefined,
      disableControlMaster: this.systemSshControlMasterDisabledForSession,
      gssapiOnly: this.systemSshGssapiOnlyForSession
    }
  }
  /** True when exec channels forward an SSH agent over a persistent SSH session (ssh2 or ControlMaster). */
  hasPersistentAgentForwarding(): boolean {
    if (this.useSystemSshTransport) {
      const resolved = this.systemSshResolvedConfig ?? this.hostKeyResolvedConfig
      if (!resolved?.forwardAgent && !resolved?.forwardAgentSocket) {
        return false
      }
      return (
        this.canRunConcurrentExecCommands() ||
        hasPersistentUserConfiguredControlMaster(this.target, this.controlMasterOptions())
      )
    }
    return this.ssh2AgentForwardEnabled
  }
  getTarget(): SshTarget {
    return { ...this.target }
  }
  getHostKeyFingerprint(): string | undefined {
    // System SSH exposes no negotiated key; stale ssh2 fingerprints may identify a different load-balanced host.
    return this.useSystemSshTransport ? undefined : this.hostKeyFingerprint
  }

  setCallbacks(callbacks: SshConnectionCallbacks): void {
    this.callbacks = callbacks
  }

  // Cached credentials suppress redundant reconnect prompts.
  hasCachedCredential(): boolean {
    return this.cachedPassphrase != null || this.cachedPassword != null
  }

  /** The user is answering a prompt, or answered one this connection's own retry has yet to use. */
  isAwaitingCredential(): boolean {
    if (this.openCredentialPrompts > 0) {
      return true
    }
    const retrying = this.state.status === 'connecting' || this.state.status === 'reconnecting'
    const answered =
      this.hasCachedCredential() ||
      this.keyboardInteractivePasswordState.unprovenNewPassword !== null
    return retrying && !this.signInVerified && answered
  }

  /** Null unless the host accepted it, so a wrong password is asked for again, not replayed. */
  getReusableCredentials(): SshCachedCredentials | null {
    if (!this.signInVerified || !this.hasCachedCredential()) {
      return null
    }
    return { password: this.cachedPassword, passphrase: this.cachedPassphrase }
  }

  protected sessionChannelHost(): SshSessionChannelHost {
    return {
      target: this.target,
      client: () => this.client,
      usesSystemSshTransport: () => this.useSystemSshTransport,
      isDisposed: () => this.disposed,
      isConnected: () => this.state.status === 'connected',
      systemSshBuildArgsOptions: () => this.getSystemSshBuildArgsOptions(),
      systemCommandChannels: this.systemCommandChannels
    }
  }

  private reconnectHost(): SshConnectionReconnectHost {
    return {
      targetId: this.target.id,
      label: this.target.label,
      isDisposed: () => this.disposed,
      status: () => this.state.status,
      isAwaitingCredential: () => this.isAwaitingCredential(),
      claimGeneration: () => ++this.connectGeneration,
      currentGeneration: () => this.connectGeneration,
      isCurrentAttempt: (connectGeneration) => this.isCurrentConnectAttempt(connectGeneration),
      attemptConnect: (connectGeneration) => this.attemptConnect(connectGeneration),
      closeTransportsForReconnect: () => this.closeTransportsForReconnect(),
      setReconnectAttempt: (attempt) => {
        this.state.reconnectAttempt = attempt
      },
      setState: (status, error) => this.setState(status, error)
    }
  }

  protected isCurrentConnectAttempt(connectGeneration: number): boolean {
    return !this.disposed && connectGeneration === this.connectGeneration
  }

  getSystemSshBuildArgsOptions(): SystemSshBuildArgsOptions {
    const options: SystemSshBuildArgsOptions = {}
    if (this.systemSshResolvedConfig) {
      options.resolvedConfig = this.systemSshResolvedConfig
    }
    // Resolve alias claims outside the arg builder so filesystem state does not make argument construction machine-dependent.
    if (this.target.configHost && !mayUserSshConfigClaimAlias(this.target.configHost)) {
      options.aliasClaimedByConfig = false
    }
    if (this.systemSshControlMasterDisabledForSession) {
      options.disableControlMaster = true
    }
    if (this.systemSshGssapiOnlyForSession) {
      options.gssapiOnly = true
    }
    if (this.systemSshLoopbackRoute) {
      options.loopbackRoute = this.systemSshLoopbackRoute.args
    }
    if (this.systemSshPath) {
      options.sshPath = this.systemSshPath
    }
    if (this.systemSshHostKeyPinFiles) {
      options.hostKeyPinFiles = this.systemSshHostKeyPinFiles
    }
    if (this.systemSshAskpassBridge && !this.systemSshGssapiOnlyForSession) {
      options.env = this.systemSshAskpassBridge.env
    }
    return options
  }

  protected setState(status: SshConnectionStatus, error?: string): void {
    if (status === 'auth-failed' || status === 'connected') {
      this.signInVerified = status === 'connected'
    }
    this.state = {
      ...this.state,
      status,
      error: error ?? null,
      supportsFolderDownload: status === 'connected' && !this.useSystemSshTransport
    }
    this.callbacks.onStateChange(this.target.id, { ...this.state })
  }

  protected abstract attemptConnect(connectGeneration?: number): Promise<void>
  protected abstract closeTransportsForReconnect(): void
}
