import type { SshTarget } from '../../../../shared/remote-runtime/ssh/ssh-types'
import type { SshResolvedConfig } from '../../config/ssh-g-config-resolution'
import type { SystemSshBuildArgsOptions, SystemSshLoopbackRouteArgs } from '../system-ssh-args'
import {
  shouldUseSystemSshLoopbackRoute,
  startSystemSshLoopbackRoute,
  type SystemSshLoopbackRoute
} from './system-ssh-loopback-route'

type SystemSshLoopbackHost = {
  target: SshTarget
  /** The connect attempt is current and still runs over system SSH. */
  isWanted: (connectGeneration: number) => boolean
}

/** The one loopback forward a system-SSH connection may hold, or be starting. */
export class SystemSshLoopback {
  private route: SystemSshLoopbackRoute | null = null
  private starting: { generation: number; controller: AbortController } | null = null

  constructor(private readonly host: SystemSshLoopbackHost) {}

  get routeArgs(): SystemSshLoopbackRouteArgs | undefined {
    return this.route?.args
  }

  /** Off the connect path: commands keep the direct proxy route until the forward is proven. */
  start(
    connectGeneration: number,
    resolvedConfig: SshResolvedConfig | null,
    options: SystemSshBuildArgsOptions
  ): void {
    if (
      !this.host.isWanted(connectGeneration) ||
      this.route ||
      // Do not let a superseded route start block the new generation.
      this.starting?.generation === connectGeneration ||
      !shouldUseSystemSshLoopbackRoute(this.host.target, resolvedConfig, options)
    ) {
      return
    }
    const controller = new AbortController()
    this.starting = { generation: connectGeneration, controller }
    const settle = (): void => {
      if (this.starting?.controller === controller) {
        this.starting = null
      }
    }
    startSystemSshLoopbackRoute(
      this.host.target,
      options,
      process.platform,
      controller.signal
    ).then(
      (route) => {
        settle()
        if (controller.signal.aborted || !this.host.isWanted(connectGeneration)) {
          route.dispose()
          return
        }
        this.route = route
        route.onExit(() => {
          if (this.route === route) {
            this.route = null
          }
        })
      },
      () => {
        // The route is an optimization; direct per-command proxy logins still work.
        settle()
      }
    )
  }

  stop(): void {
    this.starting?.controller.abort()
    this.starting = null
    this.route?.dispose()
    this.route = null
  }
}
