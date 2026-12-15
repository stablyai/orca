import { getOrcaControlSocketPath } from '../system-transport/system-ssh-args'
import {
  shouldUseSystemSshLoopbackRoute,
  startSystemSshLoopbackRoute
} from '../system-transport/forwarding/system-ssh-loopback-route'
import { removeControlSocketPath } from '../system-transport/ssh-control-socket'
import {
  isAuthError,
  isPassphraseError,
  isDefiniteSystemSshHostFailure
} from './reconnect/ssh-reconnect-error-classification'
import type { SshResolvedConfig } from '../config/ssh-g-config-resolution'
import { createCancelledConnectAttemptError } from './reconnect/ssh-connect-attempt-cancellation'
import { spawnTrackedSystemSshChannel } from './channels/ssh-connection-session-channels'
import { cloneResolvedConfig, waitForSystemSshProbe } from './ssh-system-ssh-probe'
import { SshConnectionTeardown } from './ssh-connection-teardown'

export abstract class SshConnectionSystemTransport extends SshConnectionTeardown {
  private async doSystemSshProbe(connectGeneration: number): Promise<void> {
    if (!this.isCurrentConnectAttempt(connectGeneration)) {
      throw createCancelledConnectAttemptError()
    }
    this.useSystemSshTransport = true
    this.client = null
    this.killProxy()

    // Probe before platform detection: raw echo works in POSIX, cmd and PowerShell; /bin/sh wrapping does not.
    const channel = spawnTrackedSystemSshChannel(
      this.sessionChannelHost(),
      'echo ORCA-SYSTEM-SSH-OK',
      {
        wrapCommand: false,
        closeStdin: true
      }
    )
    try {
      await waitForSystemSshProbe(channel, {
        target: this.target,
        resolvedConfig: () => this.systemSshResolvedConfig,
        isCurrentAttempt: () => this.isCurrentConnectAttempt(connectGeneration),
        onConnected: () => {
          this.setState('connected')
          this.startSystemSshLoopbackRoute(connectGeneration)
        },
        untrackChannel: (probeChannel) => this.systemCommandChannels.delete(probeChannel)
      })
    } catch (err) {
      // Stale probe cleanup must not strip its replacement's transport.
      if (this.isCurrentConnectAttempt(connectGeneration)) {
        this.useSystemSshTransport = false
        this.systemSshResolvedConfig = null
      }
      throw err
    }
  }

  protected async doSystemSshProbeWithControlMasterRetry(
    connectGeneration: number,
    resolved: SshResolvedConfig | null,
    gssapiOnly = false
  ): Promise<void> {
    if (!this.isCurrentConnectAttempt(connectGeneration)) {
      throw createCancelledConnectAttemptError()
    }
    this.systemSshResolvedConfig = cloneResolvedConfig(resolved)
    this.systemSshControlMasterDisabledForSession = false
    this.systemSshGssapiOnlyForSession = gssapiOnly
    const controlPath = getOrcaControlSocketPath(this.target, {
      resolvedConfig: this.systemSshResolvedConfig,
      gssapiOnly: this.systemSshGssapiOnlyForSession
    })
    try {
      await this.doSystemSshProbe(connectGeneration)
    } catch (err) {
      if (!controlPath || !this.isCurrentConnectAttempt(connectGeneration)) {
        throw err
      }
      removeControlSocketPath(controlPath)
      // A stuck master can cause the first timeout; give it one retry before doubling ladder backoff.
      if (
        isDefiniteSystemSshHostFailure(err) ||
        (err instanceof Error && (isAuthError(err) || isPassphraseError(err)))
      ) {
        throw err
      }
      this.systemSshResolvedConfig = cloneResolvedConfig(resolved)
      this.systemSshControlMasterDisabledForSession = true
      try {
        await this.doSystemSshProbe(connectGeneration)
      } catch (retryErr) {
        if (this.isCurrentConnectAttempt(connectGeneration)) {
          this.systemSshControlMasterDisabledForSession = false
        }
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
