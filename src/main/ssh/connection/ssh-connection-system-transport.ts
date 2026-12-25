import type { ClientChannel } from 'ssh2'
import { recordSshSignInAwaited } from '../authentication/ssh-credential-decline'
import { getOrcaControlSocketPath } from '../system-transport/system-ssh-args'
import { createSystemSshAskpassBridge } from '../system-transport/system-ssh-askpass'
import type { UserAskpassRequest } from '../system-transport/user-askpass-helper'
import {
  shouldUseSystemSshLoopbackRoute,
  startSystemSshLoopbackRoute
} from '../system-transport/forwarding/system-ssh-loopback-route'
import { removeControlSocketPath } from '../system-transport/ssh-control-socket'
import {
  isAuthError,
  isClosedProxyProbeError,
  isPassphraseError,
  isDefiniteSystemSshHostFailure
} from './reconnect/ssh-reconnect-error-classification'
import type { SshResolvedConfig } from '../config/ssh-g-config-resolution'
import { createCancelledConnectAttemptError } from './reconnect/ssh-connect-attempt-cancellation'
import { spawnTrackedSystemSshChannel } from './channels/ssh-connection-session-channels'
import type { SshCredentialKind } from './ssh-connection-callbacks'
import { cloneResolvedConfig, waitForSystemSshProbe } from './ssh-system-ssh-probe'
import { SshConnectionTeardown } from './ssh-connection-teardown'

const MAX_SIGN_IN_STDERR_CHARS = 4096

export abstract class SshConnectionSystemTransport extends SshConnectionTeardown {
  private userAskpassAnswers = 0

  /** Gate every credential rung by generation: stale verifier denials are deliberately unrecorded, so error shape cannot prevent orphan prompts. Undefined falls through to the original failure. */
  protected async requestCredential(
    kind: SshCredentialKind,
    detail: string,
    connectGeneration: number,
    echo?: boolean,
    abandoned?: AbortSignal,
    userAskpass?: UserAskpassRequest
  ): Promise<string | null | undefined> {
    if (!this.isCurrentConnectAttempt(connectGeneration)) {
      return undefined
    }
    this.openCredentialPrompts += 1
    try {
      const answer = await this.callbacks.onCredentialRequest?.(
        this.target.id,
        kind,
        detail,
        echo,
        this.credentialAbortController.signal,
        abandoned,
        userAskpass
      )
      if (userAskpass && typeof answer === 'string') {
        this.userAskpassAnswers += 1
      }
      return answer
    } finally {
      this.openCredentialPrompts -= 1
    }
  }

  /** The helper would give the same refused answer to every later command, unseen by the user. */
  protected async stopUserAskpassOnRefusal(
    opening: Promise<ClientChannel>
  ): Promise<ClientChannel> {
    const answersBefore = this.userAskpassAnswers
    const channel = await opening
    let stderrTail = ''
    channel.stderr.on('data', (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString()).slice(-MAX_SIGN_IN_STDERR_CHARS)
    })
    channel.once('close', (code: number | null) => {
      if (
        code === 255 &&
        this.userAskpassAnswers !== answersBefore &&
        isAuthError(new Error(stderrTail))
      ) {
        recordSshSignInAwaited(this.target.id)
      }
    })
    return channel
  }

  private async doSystemSshProbe(connectGeneration: number): Promise<void> {
    if (!this.isCurrentConnectAttempt(connectGeneration)) {
      throw createCancelledConnectAttemptError()
    }
    this.useSystemSshTransport = true
    this.client = null
    this.killProxy()

    const answersBefore = this.userAskpassAnswers
    let interacted = false
    let extendProbeTimeout: (() => void) | null = null
    const askpassBridge = this.systemSshAskpassBridge
    // Without askpass (Windows), OpenSSH cannot tell Orca that it asked for a security key touch.
    const mayHideTouch = !askpassBridge && this.systemSshPath !== null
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
      const channel = spawnTrackedSystemSshChannel(
        this.sessionChannelHost(),
        'echo ORCA-SYSTEM-SSH-OK',
        {
          wrapCommand: false,
          closeStdin: true
        }
      )
      await waitForSystemSshProbe(channel, {
        target: this.target,
        resolvedConfig: () => this.systemSshResolvedConfig,
        isCurrentAttempt: () => this.isCurrentConnectAttempt(connectGeneration),
        onConnected: () => {
          askpassBridge?.markConnected()
          this.setState('connected')
          this.startSystemSshLoopbackRoute(connectGeneration)
        },
        untrackChannel: (probeChannel) => this.systemCommandChannels.delete(probeChannel),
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
      if (this.isCurrentConnectAttempt(connectGeneration)) {
        this.useSystemSshTransport = false
        this.systemSshResolvedConfig = null
        this.systemSshPath = null
        if (
          this.userAskpassAnswers !== answersBefore &&
          err instanceof Error &&
          (isAuthError(err) || isPassphraseError(err) || isClosedProxyProbeError(err))
        ) {
          recordSshSignInAwaited(this.target.id, this.credentialAbortController.signal)
        }
      }
      if ((interacted || mayHideTouch) && err instanceof Error) {
        Object.assign(err, { promptedUser: true })
      }
      throw err
    }
  }

  protected async doSystemSshProbeWithControlMasterRetry(
    connectGeneration: number,
    resolved: SshResolvedConfig | null,
    gssapiOnly = false,
    sshPath: string | null = null
  ): Promise<void> {
    if (!this.isCurrentConnectAttempt(connectGeneration)) {
      throw createCancelledConnectAttemptError()
    }
    void this.systemSshAskpassBridge?.dispose()
    this.systemSshAskpassBridge = null
    this.systemSshResolvedConfig = cloneResolvedConfig(resolved)
    this.systemSshControlMasterDisabledForSession = false
    this.systemSshGssapiOnlyForSession = gssapiOnly
    this.systemSshPath = sshPath

    const askpassBridge =
      !gssapiOnly && this.callbacks.onCredentialRequest
        ? await createSystemSshAskpassBridge({
            fallbackHostDetail: this.target.host || this.target.label,
            requestCredential: (kind, detail, echo, abandoned, userAskpass) =>
              this.requestCredential(kind, detail, connectGeneration, echo, abandoned, userAskpass)
          }).catch((err: unknown) => {
            console.warn('[ssh] Failed to start SSH_ASKPASS bridge:', err)
            return null
          })
        : null
    if (!this.isCurrentConnectAttempt(connectGeneration)) {
      void askpassBridge?.dispose()
      throw createCancelledConnectAttemptError()
    }
    this.systemSshAskpassBridge = askpassBridge

    const controlPath = getOrcaControlSocketPath(this.target, {
      resolvedConfig: this.systemSshResolvedConfig,
      gssapiOnly: this.systemSshGssapiOnlyForSession
    })
    const clearFailedAskpass = (): void => {
      if (this.systemSshAskpassBridge === askpassBridge) {
        this.systemSshAskpassBridge = null
      }
      void askpassBridge?.dispose()
    }
    try {
      await this.doSystemSshProbe(connectGeneration)
    } catch (err) {
      if (!controlPath || !this.isCurrentConnectAttempt(connectGeneration)) {
        clearFailedAskpass()
        throw err
      }
      removeControlSocketPath(controlPath)
      // A stuck master can cause the first timeout; give it one retry before doubling ladder backoff.
      if (
        isDefiniteSystemSshHostFailure(err) ||
        isClosedProxyProbeError(err) ||
        (err instanceof Error && (isAuthError(err) || isPassphraseError(err)))
      ) {
        clearFailedAskpass()
        throw err
      }
      this.systemSshResolvedConfig = cloneResolvedConfig(resolved)
      this.systemSshControlMasterDisabledForSession = true
      this.systemSshPath = sshPath
      try {
        await this.doSystemSshProbe(connectGeneration)
      } catch (retryErr) {
        if (this.isCurrentConnectAttempt(connectGeneration)) {
          this.systemSshControlMasterDisabledForSession = false
          this.systemSshPath = null
        }
        clearFailedAskpass()
        throw retryErr
      }
    }
  }

  /** Off the connect path: commands keep the direct proxy route until the forward is proven. */
  private startSystemSshLoopbackRoute(connectGeneration: number): void {
    const options = this.getSystemSshBuildArgsOptions()
    if (
      !this.isCurrentConnectAttempt(connectGeneration) ||
      !this.useSystemSshTransport ||
      this.systemSshLoopbackRoute ||
      this.systemSshLoopbackRouteStartingGeneration === connectGeneration ||
      !shouldUseSystemSshLoopbackRoute(this.target, this.systemSshResolvedConfig, options)
    ) {
      return
    }
    // Do not let a superseded route start block the new generation.
    this.systemSshLoopbackRouteStartingGeneration = connectGeneration
    const controller = new AbortController()
    this.systemSshLoopbackRouteAbortController = controller
    const settle = (): void => {
      if (this.systemSshLoopbackRouteAbortController === controller) {
        this.systemSshLoopbackRouteStartingGeneration = null
        this.systemSshLoopbackRouteAbortController = null
      }
    }
    startSystemSshLoopbackRoute(this.target, options, process.platform, controller.signal).then(
      (route) => {
        settle()
        if (
          controller.signal.aborted ||
          !this.isCurrentConnectAttempt(connectGeneration) ||
          !this.useSystemSshTransport
        ) {
          route.dispose()
          return
        }
        this.systemSshLoopbackRoute = route
        route.onExit(() => {
          if (this.systemSshLoopbackRoute === route) {
            this.systemSshLoopbackRoute = null
          }
        })
      },
      () => {
        // The route is an optimization; direct per-command proxy logins still work.
        settle()
      }
    )
  }
}
