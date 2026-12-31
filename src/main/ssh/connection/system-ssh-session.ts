import type { ClientChannel } from 'ssh2'
import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import { mayUserSshConfigClaimAlias } from '../config/ssh-config-alias-claim'
import type { SshResolvedConfig } from '../config/ssh-g-config-resolution'
import {
  digestAskpassAnswer,
  forgetRefusedAskpassAnswer,
  isRefusedAskpassAnswer,
  recordRefusedAskpassAnswer
} from '../authentication/refused-askpass-answers'
import { recordSshSignInAwaited } from '../authentication/ssh-credential-decline'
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
  signIn: Pick<SshSignIn, 'canPrompt' | 'promptSignal' | 'requestCredential'>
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
  private gssapiOnly = false
  private sshPath: string | null = null
  private askpassBridge: SystemSshAskpassBridge | null = null
  /** Digests of the user's helper answers that the current probe sent. */
  private probeAnswers = new Set<string>()

  constructor(private readonly host: SystemSshSessionHost) {
    this.loopback = new SystemSshLoopback({
      target: host.target,
      isWanted: (connectGeneration) => host.attempts.isCurrent(connectGeneration) && this.inUse
    })
    this.commandHost = {
      target: host.target,
      isDisposed: () => host.attempts.isDisposed,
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
    if (!resolved?.forwardAgent && !resolved?.forwardAgentSocket) {
      return false
    }
    return (
      this.hasOrcaControlMaster() ||
      hasPersistentUserConfiguredControlMaster(this.host.target, this.controlMasterOptions())
    )
  }

  buildArgsOptions(): SystemSshBuildArgsOptions {
    const { target } = this.host
    const options: SystemSshBuildArgsOptions = {}
    if (this.resolvedConfig) {
      options.resolvedConfig = this.resolvedConfig
    }
    // Resolve alias claims outside the arg builder so filesystem state does not make argument construction machine-dependent.
    if (target.configHost && !mayUserSshConfigClaimAlias(target.configHost)) {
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
    if (this.askpassBridge && !this.gssapiOnly) {
      options.env = this.askpassBridge.env
    }
    return options
  }

  /** Probes the host through system SSH, retrying once in case a control master is stuck. */
  async connect(
    connectGeneration: number,
    resolved: SshResolvedConfig | null,
    gssapiOnly = false,
    sshPath: string | null = null
  ): Promise<void> {
    const { target, attempts, signIn } = this.host
    attempts.assertCurrent(connectGeneration)
    void this.askpassBridge?.dispose()
    this.askpassBridge = null
    this.resolvedConfig = cloneResolvedConfig(resolved)
    this.controlMasterDisabled = false
    this.gssapiOnly = gssapiOnly
    this.sshPath = sshPath

    let withheld: { digest: string; answer: string } | null = null
    const askpassBridge =
      !gssapiOnly && signIn.canPrompt
        ? await createSystemSshAskpassBridge({
            fallbackHostDetail: target.host || target.label,
            requestCredential: async (kind, detail, echo, abandoned, userAskpass) => {
              const answer = await signIn.requestCredential(
                kind,
                detail,
                connectGeneration,
                echo,
                abandoned,
                userAskpass
              )
              if (!userAskpass) {
                // The user typed what the helper said, so the host judges that answer again.
                if (withheld && withheld.answer === answer) {
                  this.probeAnswers.add(withheld.digest)
                }
                return answer
              }
              withheld = null
              if (typeof answer !== 'string') {
                return answer
              }
              const digest = digestAskpassAnswer(userAskpass.prompt, answer)
              if (isRefusedAskpassAnswer(target.id, digest)) {
                withheld = { digest, answer }
                return undefined
              }
              this.probeAnswers.add(digest)
              return answer
            },
            onUserAskpassRefused: (prompt, answer) => {
              recordRefusedAskpassAnswer(target.id, digestAskpassAnswer(prompt, answer))
              recordSshSignInAwaited(target.id)
            }
          }).catch((err: unknown) => {
            console.warn('[ssh] Failed to start SSH_ASKPASS bridge:', err)
            return null
          })
        : null
    if (!attempts.isCurrent(connectGeneration)) {
      void askpassBridge?.dispose()
      throw createCancelledConnectAttemptError()
    }
    this.askpassBridge = askpassBridge

    const controlPath = getOrcaControlSocketPath(target, {
      resolvedConfig: this.resolvedConfig,
      gssapiOnly: this.gssapiOnly
    })
    const reusedLogin = controlPath !== null && (await controlSocketExists(controlPath))
    const clearFailedAskpass = (): void => {
      if (this.askpassBridge === askpassBridge) {
        this.askpassBridge = null
      }
      void askpassBridge?.dispose()
    }
    const isCurrent = (): boolean => attempts.isCurrent(connectGeneration)
    try {
      await this.probe(connectGeneration)
    } catch (err) {
      if (!controlPath || !isCurrent()) {
        clearFailedAskpass()
        throw err
      }
      // The master creates its socket after authentication.
      const loggedIn = !reusedLogin && (await controlSocketExists(controlPath))
      await releaseControlSocketPath(controlPath, sshPath, isCurrent)
      if (!isCurrent()) {
        clearFailedAskpass()
        throw createCancelledConnectAttemptError()
      }
      // A stuck master can cause the first timeout; give it one retry before doubling ladder backoff.
      if (
        isDefiniteSystemSshHostFailure(err) ||
        isClosedProxyProbeError(err) ||
        (err instanceof Error && (isAuthError(err) || isPassphraseError(err)))
      ) {
        clearFailedAskpass()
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
        clearFailedAskpass()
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
    void this.askpassBridge?.dispose()
    this.askpassBridge = null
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
      gssapiOnly: this.gssapiOnly
    }
  }

  private async probe(connectGeneration: number): Promise<void> {
    const { target, attempts, signIn } = this.host
    attempts.assertCurrent(connectGeneration)
    this.inUse = true
    this.host.onTakeover()

    const probeAnswers = new Set<string>()
    this.probeAnswers = probeAnswers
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
      const channel = spawnTrackedSystemSshChannel(this.commandHost, 'echo ORCA-SYSTEM-SSH-OK', {
        wrapCommand: false,
        closeStdin: true
      })
      await waitForSystemSshProbe(channel, {
        target,
        resolvedConfig: () => this.resolvedConfig,
        isCurrentAttempt: () => attempts.isCurrent(connectGeneration),
        onConnected: () => {
          askpassBridge?.markConnected()
          probeAnswers.forEach((digest) => forgetRefusedAskpassAnswer(target.id, digest))
          this.host.onConnected()
          this.loopback.start(connectGeneration, this.resolvedConfig, this.buildArgsOptions())
        },
        untrackChannel: (probeChannel) => this.commandChannels.delete(probeChannel),
        bindExtendTimeout: (extend) => {
          extendProbeTimeout = extend
          if (interacted) {
            extend()
          }
        },
        wasCancelled: () => askpassBridge?.wasCancelled() === true
      })
    } catch (err) {
      // Stale probe cleanup must not strip its replacement's transport.
      if (attempts.isCurrent(connectGeneration)) {
        this.inUse = false
        this.resolvedConfig = null
        this.sshPath = null
        if (
          probeAnswers.size > 0 &&
          err instanceof Error &&
          (isAuthError(err) || isPassphraseError(err) || isClosedProxyProbeError(err))
        ) {
          // A cancelled dialog ends the probe before the host has judged the helper's answers.
          if (!askpassBridge?.wasCancelled()) {
            probeAnswers.forEach((digest) => recordRefusedAskpassAnswer(target.id, digest))
          }
          recordSshSignInAwaited(target.id, signIn.promptSignal)
        }
      }
      if ((interacted || mayHideTouch) && err instanceof Error) {
        Object.assign(err, { promptedUser: true })
      }
      throw err
    }
  }
}
