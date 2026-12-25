import {
  createSshFileUploadSession,
  downloadSshFile,
  uploadSshDirectory,
  writeSshBuffer,
  writeSshFile,
  type SshFileTransferHost,
  type SshRemoteFileOptions
} from '../file-transfer/ssh-connection-file-transfers'
import type { ClientChannel, PseudoTtyOptions, SFTPWrapper, ShellOptions } from 'ssh2'
import { INITIAL_RETRY_ATTEMPTS, INITIAL_RETRY_DELAY_MS, sleep } from './ssh-connection-timing'
import {
  isTransientError,
  isAuthError,
  isPassphraseError
} from './reconnect/ssh-reconnect-error-classification'
import type { SshExecOptions } from './ssh-exec-options'
import {
  createCancelledConnectAttemptError,
  isCancelledConnectAttemptError
} from './reconnect/ssh-connect-attempt-cancellation'
import type { FileUploadSession } from '../../providers/filesystem/provider-contract'
import {
  openSshExecChannel,
  openSshSftpChannel,
  openSshShellChannel,
  type SshExecChannelOptions
} from './channels/ssh-connection-session-channels'
import { findForcedUserAskpass } from '../system-transport/user-askpass-helper'
import { SshConnectionAttempt } from './ssh-connection-attempt'

export type { SshCachedCredentials } from './ssh-connection-base'

export class SshConnection extends SshConnectionAttempt {
  exec(cmd: string, options?: SshExecChannelOptions): Promise<ClientChannel> {
    const opening = openSshExecChannel(this.sessionChannelHost(), cmd, options)
    return this.useSystemSshTransport && findForcedUserAskpass()
      ? this.stopUserAskpassOnRefusal(opening)
      : opening
  }

  execWithClosedStdin(cmd: string, options?: SshExecOptions): Promise<ClientChannel> {
    return this.exec(cmd, { ...options, closeStdin: true })
  }

  /** Interactive login shell over a session channel with pty-req; ssh2 transport only. */
  shell(pty: PseudoTtyOptions, options: ShellOptions = {}): Promise<ClientChannel> {
    return openSshShellChannel(this.sessionChannelHost(), pty, options)
  }

  sftp(options?: AbortSignal | { signal?: AbortSignal }): Promise<SFTPWrapper> {
    return openSshSftpChannel(this.sessionChannelHost(), options)
  }

  uploadDirectory(
    localDir: string,
    remoteDir: string,
    options?: SshRemoteFileOptions & { signal?: AbortSignal }
  ): Promise<void> {
    return this.runAdmitted(() =>
      uploadSshDirectory(this.fileTransferHost(), localDir, remoteDir, options)
    )
  }

  downloadFile(
    remotePath: string,
    localPath: string,
    options?: SshRemoteFileOptions
  ): Promise<void> {
    return this.runAdmitted(() =>
      downloadSshFile(this.fileTransferHost(), remotePath, localPath, options)
    )
  }

  async openFileUploadSession(options?: SshRemoteFileOptions): Promise<FileUploadSession> {
    const session = await this.runAdmitted(() =>
      createSshFileUploadSession(this.fileTransferHost(), options)
    )
    return {
      uploadFile: (...args) => this.runAdmitted(() => session.uploadFile(...args)),
      close: () => session.close()
    }
  }

  writeFile(
    remotePath: string,
    contents: string,
    options?: SshRemoteFileOptions & { signal?: AbortSignal }
  ): Promise<void> {
    return this.runAdmitted(() =>
      writeSshFile(this.fileTransferHost(), remotePath, contents, options)
    )
  }

  writeBuffer(
    remotePath: string,
    contents: Buffer,
    options?: SshRemoteFileOptions & { append?: boolean; exclusive?: boolean }
  ): Promise<void> {
    return this.runAdmitted(() =>
      writeSshBuffer(this.fileTransferHost(), remotePath, contents, options)
    )
  }

  private fileTransferHost(): SshFileTransferHost {
    return {
      target: this.target,
      connectionKey: this,
      usesSystemSshTransport: () => this.useSystemSshTransport,
      getConnectGeneration: () => this.getConnectGeneration(),
      systemOperationSignal: () => this.systemOperationAbortController.signal,
      systemSshBuildArgsOptions: () => this.getSystemSshBuildArgsOptions(),
      sftp: (signal) => this.sftp(signal),
      exec: (command, options) => this.exec(command, options)
    }
  }

  async connect(): Promise<void> {
    if (this.disposed) {
      throw new Error('Connection disposed')
    }

    let lastError: Error | null = null

    for (let attempt = 0; attempt < INITIAL_RETRY_ATTEMPTS; attempt++) {
      const connectGeneration = ++this.connectGeneration
      try {
        await this.attemptConnect(connectGeneration)
        this.reconnector.markInitialConnect()
        return
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err))

        // Late cancellation errors must not overwrite Disconnect's published state.
        if (this.disposed) {
          throw lastError
        }

        // The replacement owns state; stale retries would fight it.
        if (
          !this.isCurrentConnectAttempt(connectGeneration) ||
          isCancelledConnectAttemptError(lastError)
        ) {
          throw lastError
        }

        if (isAuthError(lastError) || isPassphraseError(lastError)) {
          this.setState('auth-failed', lastError.message)
          throw lastError
        }

        if (!isTransientError(lastError)) {
          this.setState('error', lastError.message)
          throw lastError
        }

        if (attempt < INITIAL_RETRY_ATTEMPTS - 1) {
          await sleep(INITIAL_RETRY_DELAY_MS)
          if (!this.isCurrentConnectAttempt(connectGeneration)) {
            throw createCancelledConnectAttemptError()
          }
        }
      }
    }

    const finalError = lastError ?? new Error('Connection failed')
    this.setState('error', finalError.message)
    throw finalError
  }

  reconnect(): Promise<void> {
    return this.reconnector.reconnect()
  }

  /** Wake or network return; see SshConnectionReconnector.retryAfterNetworkReturn. */
  retryAfterNetworkReturn(nowMs = Date.now()): boolean {
    return this.reconnector.retryAfterNetworkReturn(nowMs)
  }

  /** `quiet` tears down without publishing 'disconnected', keeping a failed startup's error. */
  async disconnect(options?: { quiet?: boolean }): Promise<void> {
    this.disposed = true
    this.connectGeneration += 1
    this.reconnector.cancelTimer()
    this.cachedPassphrase = null
    this.cachedPassword = null
    this.keyboardInteractivePasswordState.unprovenNewPassword = null
    this.credentialAbortController.abort()
    try {
      this.client?.destroy()
    } catch {
      /* best-effort socket teardown */
    }
    this.client = null
    this.closeSessionTransports()
    this.reconnector.resetLadder()
    if (!options?.quiet) {
      this.setState('disconnected')
    }
  }
}
