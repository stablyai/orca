import type { ClientChannel } from 'ssh2'
import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import { mayUserSshConfigClaimAlias } from '../config/ssh-config-alias-claim'
import type { SshResolvedConfig } from '../config/ssh-g-config-resolution'
import {
  createSessionHostKeyFile,
  observeNativeHostKey,
  rememberApprovedHostKey,
  type SystemSshHostKeyPolicy
} from '../host-keys/system-ssh-host-key-pin'
import type { SshSignIn } from '../authentication/ssh-sign-in'
import {
  getOrcaControlSocketPath,
  hasPersistentUserConfiguredControlMaster,
  type SystemSshBuildArgsOptions
} from '../system-transport/system-ssh-args'
import {
  createSystemSshAskpassBridge,
  type SystemSshAskpassBridge
} from '../system-transport/system-ssh-askpass'
import { SystemSshLoopback } from '../system-transport/forwarding/system-ssh-loopback'
import {
  controlSocketExists,
  releaseControlSocketPath
} from '../system-transport/ssh-control-socket'
import {
  isAuthError,
  isClosedProxyProbeError,
  isPassphraseError,
  isDefiniteSystemSshHostFailure,
  isTransientReconnectError,
  isUnexplainedSshProbeError
} from './reconnect/ssh-reconnect-error-classification'
import { createCancelledConnectAttemptError } from './reconnect/ssh-connect-attempt-cancellation'
import {
  spawnTrackedSystemSshChannel,
  type SystemSshCommandHost
} from './channels/ssh-connection-session-channels'
import type { SshConnectAttempts } from './ssh-connect-attempts'
import { cloneResolvedConfig, waitForSystemSshProbe } from './ssh-system-ssh-probe'

type SystemSshSessionHost = {
  target: SshTarget
  attempts: Pick<SshConnectAttempts, 'isDisposed' | 'isCurrent' | 'assertCurrent'>
  signIn: Pick<SshSignIn, 'canPrompt' | 'requestCredential'>
  /** System SSH is about to become the transport. */
  onTakeover: () => void
  onConnected: () => void
}

/** The connection as run by the system `ssh` binary: its options, askpass, route and live commands. */
export class SystemSshSession {
  readonly commandHost: SystemSshCommandHost
  private readonly commandChannels = new Set<ClientChannel>()
  private readonly loopback: SystemSshLoopback
  private operationAbortController = new AbortController()
  private inUse = false
  private resolvedConfig: SshResolvedConfig | null = null
  private controlMasterDisabled = false
  private loginSocket: string | null = null
  private gssapiOnly = false
  private sshPath: string | null = null
  private hostKeyPolicy: SystemSshHostKeyPolicy | null = null
  private sessionFiles:
    | SystemSshAskpassBridge
    | Awaited<ReturnType<typeof createSessionHostKeyFile>>
    | null = null

  private get askpassBridge(): SystemSshAskpassBridge | null {
    return this.sessionFiles && 'env' in this.sessionFiles ? this.sessionFiles : null
  }

  constructor(private readonly host: SystemSshSessionHost) {
    this.loopback = new SystemSshLoopback({
      target: host.target,
      isWanted: (connectGeneration) => host.attempts.isCurrent(connectGeneration) && this.inUse
    })
    this.commandHost = {
      target: host.target,
      isDisposed: () => host.attempts.isDisposed,
      systemOperationSignal: () => this.operationSignal,
      systemSshBuildArgsOptions: () => this.buildArgsOptions(),
      systemCommandChannels: this.commandChannels
    }
  }

  get isInUse(): boolean {
    return this.inUse
  }

  get operationSignal(): AbortSignal {
    return this.operationAbortController.signal
  }

  hasOrcaControlMaster(): boolean {
    return this.orcaControlSocketPath() !== null
  }

  /** The control socket of the login that commands reuse, through Orca's ControlMaster or the user's own. */
  sharedLoginSocketPath(): string | null {
    // OpenSSH for Windows cannot share a login, whatever the user's config says.
    if (process.platform === 'win32') {
      return null
    }
    const options = this.controlMasterOptions()
    const userSocketPath = hasPersistentUserConfiguredControlMaster(this.host.target, options)
      ? options.resolvedConfig?.controlPath
      : null
    return this.orcaControlSocketPath() ?? userSocketPath ?? null
  }

  /** `attemptConfig` answers for a session that has not kept its own resolved config. */
  hasPersistentAgentForwarding(attemptConfig: SshResolvedConfig | null): boolean {
    const resolved = this.resolvedConfig ?? attemptConfig
    if (
      this.hostKeyPolicy?.forwardAgent === false ||
      (!resolved?.forwardAgent && !resolved?.forwardAgentSocket)
    ) {
      return false
    }
    return (
      this.hasOrcaControlMaster() ||
      hasPersistentUserConfiguredControlMaster(this.host.target, this.controlMasterOptions())
    )
  }

  get aliasClaimedByConfig(): boolean {
    const { target } = this.host
    return !target.configHost || mayUserSshConfigClaimAlias(target.configHost)
  }

  buildArgsOptions(): SystemSshBuildArgsOptions {
    const options: SystemSshBuildArgsOptions = {}
    if (this.resolvedConfig) {
      options.resolvedConfig = this.resolvedConfig
    }
    // Resolve alias claims outside the arg builder so filesystem state does not make argument construction machine-dependent.
    if (!(this.hostKeyPolicy?.aliasClaimedByConfig ?? this.aliasClaimedByConfig)) {
      options.aliasClaimedByConfig = false
    }
    if (this.controlMasterDisabled) {
      options.disableControlMaster = true
    }
    if (this.gssapiOnly) {
      options.gssapiOnly = true
    }
    const loopbackRoute = this.loopback.routeArgs
    if (loopbackRoute) {
      options.loopbackRoute = loopbackRoute
    }
    if (this.sshPath) {
      options.sshPath = this.sshPath
    }
    if (this.hostKeyPolicy) {
      options.hostKeyPolicy = this.hostKeyPolicy
      options.lookupFile = this.sessionFiles?.sessionKnownHostsFile
      options.sessionSignal = this.operationSignal
      if (this.loginSocket && !this.controlMasterDisabled) {
        options.loginSocket = this.loginSocket
      }
      if (this.hostKeyPolicy.configFile) {
        options.configFile = this.hostKeyPolicy.configFile
      }
    }
    if (this.askpassBridge && !this.gssapiOnly) {
      options.env = this.askpassBridge.env
      options.createCredentialWait = this.askpassBridge.createCredentialWait
    }
    if (
      process.versions.electron &&
      (options.hostKeyPolicy?.knownHostsCommand ||
        (options.hostKeyPolicy?.supportsKnownHostsCommand && !this.resolvedConfig?.hostKeyAlias))
    ) {
      options.env = { ...options.env, ELECTRON_RUN_AS_NODE: '1' }
    }
    return options
  }

  /** Probes the host through system SSH, retrying once in case a control master is stuck. */
  async connect(
    connectGeneration: number,
    resolved: SshResolvedConfig | null,
    gssapiOnly = false,
    sshPath: string | null = null,
    hostKeyPolicy: SystemSshHostKeyPolicy | null = null
  ): Promise<void> {
    const { target, attempts, signIn } = this.host
    attempts.assertCurrent(connectGeneration)
    void this.sessionFiles?.dispose()
    this.sessionFiles = null
    this.resolvedConfig = cloneResolvedConfig(resolved)
    this.controlMasterDisabled = false
    this.gssapiOnly = gssapiOnly
    this.sshPath = sshPath
    this.hostKeyPolicy = hostKeyPolicy

    const askpassBridge =
      !gssapiOnly && signIn.canPrompt
        ? await createSystemSshAskpassBridge({
            fallbackHostDetail: target.host || target.label,
            allowHostKeyConfirmation: hostKeyPolicy?.strict === false,
            requestCredential: (kind, detail, echo, abandoned) =>
              signIn.requestCredential(kind, detail, connectGeneration, echo, abandoned)
          }).catch((err: unknown) => {
            console.warn('[ssh] Failed to start SSH_ASKPASS bridge:', err)
            return null
          })
        : null
    const files =
      askpassBridge ??
      (hostKeyPolicy
        ? await createSessionHostKeyFile().catch((error: unknown) => {
            if (hostKeyPolicy.acceptNew) {
              throw error
            }
            // Independently trusted known_hosts can still be used without a pin file.
            return null
          })
        : null)
    if (!attempts.isCurrent(connectGeneration)) {
      void files?.dispose()
      throw createCancelledConnectAttemptError()
    }
    this.sessionFiles = files
    // Let OpenSSH retain exactly the approved key across independent execs and forwards
    // without enabling writes to a user trust file the user explicitly disabled.
    if (hostKeyPolicy && files) {
      this.hostKeyPolicy = {
        ...hostKeyPolicy,
        refreshTrust: (signal) => hostKeyPolicy.refreshTrust(signal, files.sessionKnownHostsFile),
        sessionFile: hostKeyPolicy.enrollment ? files.sessionKnownHostsFile : undefined,
        acceptNew: hostKeyPolicy.acceptNew && (!askpassBridge || !hostKeyPolicy.ask)
      }
    }

    const controlPath = this.orcaControlSocketPath()
    this.loginSocket = controlPath
    const reusedLogin = controlPath !== null && (await controlSocketExists(controlPath))
    const clearFailedSessionFiles = (): void => {
      if (this.sessionFiles === files) {
        this.sessionFiles = null
      }
      void files?.dispose()
    }
    const isCurrent = (): boolean => attempts.isCurrent(connectGeneration)
    try {
      await this.probe(connectGeneration)
    } catch (err) {
      if (!controlPath || !isCurrent()) {
        clearFailedSessionFiles()
        throw err
      }
      // The master creates its socket after authentication.
      const loggedIn = !reusedLogin && (await controlSocketExists(controlPath))
      await releaseControlSocketPath(controlPath, sshPath, isCurrent)
      if (!isCurrent()) {
        clearFailedSessionFiles()
        throw createCancelledConnectAttemptError()
      }
      // A stuck master can cause the first timeout; give it one retry before doubling ladder backoff.
      if (
        isDefiniteSystemSshHostFailure(err) ||
        isClosedProxyProbeError(err) ||
        (err instanceof Error && (isAuthError(err) || isPassphraseError(err)))
      ) {
        clearFailedSessionFiles()
        throw err
      }
      this.resolvedConfig = cloneResolvedConfig(resolved)
      // Without reuse every command logs in, so keep it when the old login or the network explains the failure.
      const networkFailed =
        !loggedIn &&
        err instanceof Error &&
        isTransientReconnectError(err) &&
        !isUnexplainedSshProbeError(err)
      const keepsReuse = reusedLogin || networkFailed
      this.controlMasterDisabled = !keepsReuse
      this.sshPath = sshPath
      try {
        await this.probe(connectGeneration)
      } catch (retryErr) {
        if (isCurrent()) {
          this.controlMasterDisabled = false
          this.sshPath = null
        }
        clearFailedSessionFiles()
        if (keepsReuse) {
          // The next attempt would take this login for an old one and never turn reuse off.
          await releaseControlSocketPath(controlPath, sshPath, isCurrent)
        }
        throw retryErr
      }
    }
  }

  /** Ends the session but keeps commands already running. */
  reset(): void {
    this.loopback.stop()
    this.resolvedConfig = null
    this.controlMasterDisabled = false
    this.gssapiOnly = false
    this.sshPath = null
    this.hostKeyPolicy = null
    this.loginSocket = null
    void this.sessionFiles?.dispose()
    this.sessionFiles = null
    this.inUse = false
  }

  close(): void {
    this.operationAbortController.abort()
    this.operationAbortController = new AbortController()
    for (const channel of this.commandChannels) {
      channel.close()
    }
    this.commandChannels.clear()
    this.reset()
  }

  private orcaControlSocketPath(): string | null {
    return getOrcaControlSocketPath(this.host.target, this.controlMasterOptions())
  }

  private controlMasterOptions(): SystemSshBuildArgsOptions {
    return {
      resolvedConfig: this.resolvedConfig ?? undefined,
      disableControlMaster: this.controlMasterDisabled,
      hostKeyPolicy: this.hostKeyPolicy ?? undefined,
      gssapiOnly: this.gssapiOnly
    }
  }

  private async probe(connectGeneration: number): Promise<void> {
    const { target, attempts } = this.host
    attempts.assertCurrent(connectGeneration)
    this.inUse = true
    this.host.onTakeover()

    let interacted = false
    let extendProbeTimeout: (() => void) | null = null
    const askpassBridge = this.askpassBridge
    // Without askpass (Windows), OpenSSH cannot tell Orca that it asked for a security key touch.
    const mayHideTouch = !askpassBridge && this.sshPath !== null
    askpassBridge?.beginProbe({
      onInteractionStart: () => {
        interacted = true
        extendProbeTimeout?.()
      },
      onInteractionComplete: () => {
        interacted = true
        extendProbeTimeout?.()
      }
    })

    try {
      // Probe before platform detection: raw echo works in POSIX, cmd and PowerShell; /bin/sh wrapping does not.
      const observeExisting = this.hostKeyPolicy?.enrollment?.canMatchNatively
      let nativeMatch: string | undefined
      const observation =
        this.hostKeyPolicy?.nativeFirstContact?.automatic &&
        this.sshPath &&
        this.hasOrcaControlMaster()
          ? observeNativeHostKey(this.hostKeyPolicy, this.sessionFiles?.sessionKnownHostsFile)
          : undefined
      attempts.assertCurrent(connectGeneration)
      const channel = await spawnTrackedSystemSshChannel(
        {
          ...this.commandHost,
          systemSshBuildArgsOptions: () => ({
            ...this.buildArgsOptions(),
            probeObservation:
              observeExisting || observation?.compareLogin ? 'diagnostics' : observation
          })
        },
        'echo ORCA-SYSTEM-SSH-OK',
        {
          wrapCommand: false,
          closeStdin: true
        }
      )
      await waitForSystemSshProbe(channel, {
        target,
        resolvedConfig: () => this.resolvedConfig,
        isCurrentAttempt: () => attempts.isCurrent(connectGeneration),
        onConnected: () => askpassBridge?.markConnected(),
        compareLogin: observeExisting
          ? (key, saved) => {
              if (!saved) {
                nativeMatch = key
              }
            }
          : observation?.compareLogin &&
            ((key, saved) => {
              if (saved) {
                observation.compareLogin(key)
              }
            }),
        untrackChannel: (probeChannel) => this.commandChannels.delete(probeChannel),
        bindExtendTimeout: (extend) => {
          extendProbeTimeout = extend
          if (interacted) {
            extend()
          }
        },
        wasCancelled: () => askpassBridge?.wasCancelled() === true
      }).finally(async () => {
        // Host verification precedes login. A rejected credential does not undo a confirmed key.
        attempts.assertCurrent(connectGeneration)
        const policy = this.hostKeyPolicy
        const candidate = policy?.enrollment?.candidate ?? policy?.nativeFirstContact?.candidate
        if (!policy || !candidate || policy.ephemeral || !askpassBridge) {
          return
        }
        const approved = askpassBridge.approvedFingerprintForHost(candidate)
        if (approved) {
          await rememberApprovedHostKey(policy, approved, this.operationSignal)
        }
      })
      attempts.assertCurrent(connectGeneration)
      if (observation?.finish) {
        await observation.finish(this.operationSignal)
        attempts.assertCurrent(connectGeneration)
      }
      if (this.hostKeyPolicy?.enrollment) {
        await this.hostKeyPolicy.enrollment.verifySession(
          this.hostKeyPolicy.sessionFile,
          this.operationSignal,
          nativeMatch
        )
        attempts.assertCurrent(connectGeneration)
      }
      this.host.onConnected()
      this.loopback.start(connectGeneration, this.resolvedConfig, this.buildArgsOptions())
    } catch (err) {
      // Stale probe cleanup must not strip its replacement's transport.
      if (attempts.isCurrent(connectGeneration)) {
        this.inUse = false
        this.resolvedConfig = null
        this.sshPath = null
      }
      if ((interacted || mayHideTouch) && err instanceof Error) {
        Object.assign(err, { promptedUser: true })
      }
      throw err
    }
  }
}
