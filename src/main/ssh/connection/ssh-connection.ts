import {
  createSshFileUploadSession,
  downloadSshFile,
  uploadSshDirectory,
  writeSshBuffer,
  writeSshFile,
  type SshFileTransferHost,
  type SshRemoteFileOptions
} from '../file-transfer/ssh-connection-file-transfers'
import type {
  Client as SshClient,
  ClientChannel,
  PseudoTtyOptions,
  SFTPWrapper,
  ShellOptions
} from 'ssh2'
import type {
  SshTarget,
  SshConnectionState,
  SshConnectionStatus
} from '../../../shared/remote-runtime/ssh/ssh-types'
import { SshSignIn, type SshCachedCredentials } from '../authentication/ssh-sign-in'
import type { SystemSshBuildArgsOptions } from '../system-transport/system-ssh-args'
import type { SshExecOptions } from './ssh-exec-options'
import { SshConnectionReconnector } from './reconnect/ssh-connection-reconnect'
import type { FileUploadSession } from '../../providers/filesystem/provider-contract'
import {
  openSshExecChannel,
  openSshSftpChannel,
  openSshShellChannel,
  type SshExecChannelOptions,
  type SshSessionChannelHost
} from './channels/ssh-connection-session-channels'
import type { SshConnectionCallbacks } from './ssh-connection-callbacks'
import { SshConnectAttempts } from './ssh-connect-attempts'
import { dialSsh } from './ssh-dial'
import { connectSshWithRetries } from './ssh-initial-connect'
import { Ssh2Session } from './ssh2-session'
import { SystemSshSession } from './system-ssh-session'

/** One SSH host's connection, over ssh2 or the system `ssh` binary, redialled until disconnect(). */
export class SshConnection {
  private readonly attempts = new SshConnectAttempts()
  private readonly signIn: SshSignIn
  private readonly ssh2: Ssh2Session
  private readonly systemSsh: SystemSshSession
  private readonly reconnector: SshConnectionReconnector
  private readonly channelHost: SshSessionChannelHost
  private readonly fileTransferHost: SshFileTransferHost
  private state: SshConnectionState

  constructor(
    private readonly target: SshTarget,
    private callbacks: SshConnectionCallbacks,
    credentials?: SshCachedCredentials
  ) {
    const { attempts } = this
    this.signIn = new SshSignIn(
      {
        target,
        attempts,
        callbacks: () => this.callbacks,
        isSilentRedial: () => this.reconnector.isSilent
      },
      credentials
    )
    this.ssh2 = new Ssh2Session({
      target,
      attempts,
      signIn: this.signIn,
      onConnected: () => this.setState('connected'),
      onDropped: () => this.reconnector.scheduleReconnect()
    })
    this.systemSsh = new SystemSshSession({
      target,
      attempts,
      signIn: this.signIn,
      onTakeover: () => this.ssh2.standDown(),
      onConnected: () => this.setState('connected')
    })
    this.reconnector = new SshConnectionReconnector({
      targetId: target.id,
      label: target.label,
      isDisposed: () => attempts.isDisposed,
      status: () => this.state.status,
      isAwaitingCredential: () => this.isAwaitingCredential(),
      claimGeneration: () => attempts.claim(),
      currentGeneration: () => attempts.generation,
      isCurrentAttempt: (connectGeneration) => attempts.isCurrent(connectGeneration),
      attemptConnect: (connectGeneration) => this.dial(connectGeneration),
      closeTransportsForReconnect: () => this.closeTransportsForReconnect(),
      setReconnectAttempt: (attempt) => {
        this.state.reconnectAttempt = attempt
      },
      setState: (status, error) => this.setState(status, error),
      markSignInRefused: () => this.signIn.recordStatus('auth-failed')
    })
    this.channelHost = {
      ...this.systemSsh.commandHost,
      client: () => this.ssh2.client,
      usesSystemSshTransport: () => this.systemSsh.isInUse,
      isConnected: () => this.state.status === 'connected'
    }
    this.fileTransferHost = {
      target,
      connectionKey: this,
      usesSystemSshTransport: () => this.systemSsh.isInUse,
      getConnectGeneration: () => attempts.generation,
      systemOperationSignal: () => this.systemSsh.operationSignal,
      systemSshBuildArgsOptions: () => this.systemSsh.buildArgsOptions(),
      sftp: (signal) => this.sftp(signal),
      exec: (command, options) => this.exec(command, options)
    }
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
    return this.attempts.isDisposed
  }

  getConnectGeneration(): number {
    return this.attempts.generation
  }

  getClient(): SshClient | null {
    return this.ssh2.client
  }

  getTarget(): SshTarget {
    return { ...this.target }
  }

  usesSystemSshTransport(): boolean {
    return this.systemSsh.isInUse
  }

  getSystemSshBuildArgsOptions(): SystemSshBuildArgsOptions {
    return this.systemSsh.buildArgsOptions()
  }

  canRunConcurrentExecCommands(): boolean {
    return !this.systemSsh.isInUse || this.systemSsh.hasOrcaControlMaster()
  }

  /** The control socket of the login that system SSH commands reuse; null when each makes, and asks for, its own. */
  sharedLoginSocketPath(): string | null {
    return this.systemSsh.isInUse ? this.systemSsh.sharedLoginSocketPath() : null
  }

  /** True when exec channels forward an SSH agent over a persistent SSH session (ssh2 or ControlMaster). */
  hasPersistentAgentForwarding(): boolean {
    return this.systemSsh.isInUse
      ? this.systemSsh.hasPersistentAgentForwarding(this.ssh2.resolvedConfig)
      : this.ssh2.forwardsAgent
  }

  getHostKeyFingerprint(): string | undefined {
    // System SSH exposes no negotiated key; stale ssh2 fingerprints may identify a different load-balanced host.
    return this.systemSsh.isInUse ? undefined : this.ssh2.hostKeyFingerprint
  }

  setCallbacks(callbacks: SshConnectionCallbacks): void {
    this.callbacks = callbacks
  }

  hasCachedCredential(): boolean {
    return this.signIn.hasCachedCredential
  }

  isAwaitingCredential(): boolean {
    return this.signIn.isAwaitingCredential(this.state.status)
  }

  getReusableCredentials(): SshCachedCredentials | null {
    return this.signIn.getReusableCredentials()
  }

  exec(cmd: string, options?: SshExecChannelOptions): Promise<ClientChannel> {
    return openSshExecChannel(this.channelHost, cmd, options)
  }

  execWithClosedStdin(cmd: string, options?: SshExecOptions): Promise<ClientChannel> {
    return this.exec(cmd, { ...options, closeStdin: true })
  }

  /** Interactive login shell over a session channel with pty-req; ssh2 transport only. */
  shell(pty: PseudoTtyOptions, options: ShellOptions = {}): Promise<ClientChannel> {
    return openSshShellChannel(this.channelHost, pty, options)
  }

  sftp(options?: AbortSignal | { signal?: AbortSignal }): Promise<SFTPWrapper> {
    return openSshSftpChannel(this.channelHost, options)
  }

  uploadDirectory(
    localDir: string,
    remoteDir: string,
    options?: SshRemoteFileOptions & { signal?: AbortSignal }
  ): Promise<void> {
    return this.attempts.runAdmitted(() =>
      uploadSshDirectory(this.fileTransferHost, localDir, remoteDir, options)
    )
  }

  downloadFile(
    remotePath: string,
    localPath: string,
    options?: SshRemoteFileOptions
  ): Promise<void> {
    return this.attempts.runAdmitted(() =>
      downloadSshFile(this.fileTransferHost, remotePath, localPath, options)
    )
  }

  async openFileUploadSession(options?: SshRemoteFileOptions): Promise<FileUploadSession> {
    const session = await this.attempts.runAdmitted(() =>
      createSshFileUploadSession(this.fileTransferHost, options)
    )
    return {
      uploadFile: (...args) => this.attempts.runAdmitted(() => session.uploadFile(...args)),
      close: () => session.close()
    }
  }

  writeFile(
    remotePath: string,
    contents: string,
    options?: SshRemoteFileOptions & { signal?: AbortSignal }
  ): Promise<void> {
    return this.attempts.runAdmitted(() =>
      writeSshFile(this.fileTransferHost, remotePath, contents, options)
    )
  }

  writeBuffer(
    remotePath: string,
    contents: Buffer,
    options?: SshRemoteFileOptions & { append?: boolean; exclusive?: boolean }
  ): Promise<void> {
    return this.attempts.runAdmitted(() =>
      writeSshBuffer(this.fileTransferHost, remotePath, contents, options)
    )
  }

  connect(): Promise<void> {
    return connectSshWithRetries({
      attempts: this.attempts,
      dial: (connectGeneration) => this.dial(connectGeneration),
      onConnected: () => this.reconnector.markInitialConnect(),
      setState: (status, error) => this.setState(status, error)
    })
  }

  reconnect(): Promise<void> {
    return this.reconnector.reconnect()
  }

  /** Wake or network return; see SshConnectionReconnector.retryAfterNetworkReturn. */
  retryAfterNetworkReturn(nowMs = Date.now()): boolean {
    return this.reconnector.retryAfterNetworkReturn(nowMs)
  }

  /** Redials a given-up host for nobody: it never asks for a sign-in; see SshConnectionReconnector. */
  retrySilently(): boolean {
    return this.reconnector.retrySilently()
  }

  /** `quiet` tears down without publishing 'disconnected', keeping a failed startup's error. */
  async disconnect(options?: { quiet?: boolean }): Promise<void> {
    this.attempts.dispose()
    this.reconnector.cancelTimer()
    this.signIn.forget()
    this.ssh2.destroyClient()
    this.ssh2.abandonHandshakes()
    this.systemSsh.close()
    this.reconnector.resetLadder()
    if (!options?.quiet) {
      this.setState('disconnected')
    }
  }

  private closeTransportsForReconnect(): void {
    this.attempts.claim()
    this.ssh2.destroyClient()
    this.signIn.restartPrompts()
    this.ssh2.abandonHandshakes()
    this.systemSsh.close()
  }

  private dial(connectGeneration: number): Promise<void> {
    return dialSsh(
      {
        target: this.target,
        attempts: this.attempts,
        signIn: this.signIn,
        ssh2: this.ssh2,
        systemSsh: this.systemSsh,
        publishStatus: (status) => this.setState(status)
      },
      connectGeneration
    )
  }

  private setState(status: SshConnectionStatus, error?: string): void {
    this.signIn.recordStatus(status)
    this.state = {
      ...this.state,
      status,
      error: error ?? null,
      supportsFolderDownload: status === 'connected' && !this.systemSsh.isInUse
    }
    this.callbacks.onStateChange(this.target.id, { ...this.state })
  }
}
