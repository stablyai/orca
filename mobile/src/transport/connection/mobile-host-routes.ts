import { runRouteCommand } from '../../../../src/shared/remote-runtime/routes/route-commands'
import { isTailscaleEndpoint } from '../../../../src/shared/remote-runtime/remote-runtime-tailscale-hint'
import { DirectRouteController } from '../../../../src/shared/remote-runtime/routes/direct-route-controller'
import {
  firstVerifiedRoute,
  type VerifiedRoute
} from '../../../../src/shared/remote-runtime/routes/route-dial'
import {
  RouteError,
  routeCandidates,
  routePreferences,
  type RouteSnapshot
} from '../../../../src/shared/remote-runtime/routes/route-preferences'
import { saveHostRoutePreferences } from '../../host-catalog/host-route-preferences'
import type { HostProfile } from '../../host-catalog/host-profile'
import { isPairingRelayRpcUnavailable } from '../../pairing/pairing-relay-rpc-unavailable'
import {
  directPathForEndpoint,
  waitForAuthenticatedSession
} from '../relay/mobile-direct-endpoint-probe'
import type { DirectReturnCandidate } from '../relay/mobile-direct-return-probe'
import type { RpcClient } from '../rpc/rpc-client-contract'
import { pairingDirectEndpointsRead } from './host-direct-endpoints-read'
import type { HostDirectEndpointFollower } from './host-direct-endpoint-follower'
import { hostStatusProbe, readProbedHostStatus } from './host-status-probe-operations'
import { MobileDirectDial } from './mobile-direct-dial'
import { evaluateCompat } from './protocol-compat'
import type { StableLogicalRpcClient } from './stable-logical-rpc-client'

type Open = (endpoint: string, dial: MobileDirectDial) => RpcClient

export class MobileHostRoutes implements HostDirectEndpointFollower {
  private logical?: StableLogicalRpcClient
  private readonly listeners = new Set<() => void>()
  private snapshot?: RouteSnapshot
  private foreground = true
  private returning?: AbortController
  readonly controller: DirectRouteController<RpcClient>

  constructor(
    private readonly host: HostProfile,
    private readonly open: Open,
    invalidatePrimedHost?: () => void
  ) {
    const prefs = routePreferences(
      host.endpoint,
      host.routePreferences,
      host.directEndpointOrigin === 'manual'
    )
    this.controller = new DirectRouteController(host.endpoint, prefs, {
      probe: this.probe,
      discover: async (signal) => {
        const logical = this.live()
        if (logical.getState() !== 'connected') {
          throw new RouteError('unreachable')
        }
        const reply = await pairingDirectEndpointsRead.request(
          logical,
          {},
          { signal, timeoutMs: 5000, failWhenDisconnected: true }
        )
        if (isPairingRelayRpcUnavailable(reply)) {
          throw new RouteError('unsupported')
        }
        return pairingDirectEndpointsRead.interpret(reply).endpoints
      },
      save: async (next, paired, revision) => {
        await saveHostRoutePreferences(this.host, this.controller.paired, next, paired, revision)
        invalidatePrimedHost?.()
      },
      changed: () => {
        this.snapshot = undefined
        this.listeners.forEach((listener) => listener())
      }
    })
  }

  bind(logical: StableLogicalRpcClient): void {
    this.logical = logical
    logical.directRoutes = {
      read: () => (this.snapshot ??= this.controller.snapshot()),
      subscribe: (listener) => {
        this.listeners.add(listener)
        return () => this.listeners.delete(listener)
      },
      run: (command) => {
        if (this.returning && command.kind !== 'listRoutes') {
          this.returning.abort()
          this.returning = undefined
          this.controller.noteAttempt(null)
        }
        return runRouteCommand(this.controller, command)
      }
    }
  }

  private live(): StableLogicalRpcClient {
    if (!this.logical || !this.foreground) {
      throw new RouteError('cancelled')
    }
    return this.logical
  }

  private readonly probe = async (
    endpoint: string,
    timeout: number | undefined,
    signal: AbortSignal
  ): Promise<VerifiedRoute<RpcClient>> => {
    const logical = this.live()
    const generation = logical.getGeneration()
    const dial = new MobileDirectDial(this.controller, endpoint, timeout)
    const session = this.open(endpoint, dial)
    let adopted = false
    try {
      await waitForAuthenticatedSession(session, 12_000, signal, dial.canRetryProbe)
      const reply = await hostStatusProbe.request(
        session,
        {},
        { signal, timeoutMs: 5000, failWhenDisconnected: true }
      )
      const status = readProbedHostStatus(reply)?.status
      if (
        !status ||
        evaluateCompat({
          desktopProtocolVersion: status.protocolVersion,
          desktopMinCompatibleMobileVersion: status.minCompatibleMobileVersion
        }).kind === 'blocked'
      ) {
        throw new RouteError('authorization')
      }
      return {
        value: session,
        activate: async (activeSignal) => {
          await logical.migrateTo(
            session,
            directPathForEndpoint(endpoint),
            undefined,
            () =>
              activeSignal.aborted ||
              session.getState() !== 'connected' ||
              session.getDirectEndpoint?.() !== endpoint ||
              this.logical !== logical ||
              generation !== logical.getGeneration() ||
              !this.foreground
          )
          adopted = true
        },
        close: () => {
          if (!adopted) {
            session.close()
          }
        }
      }
    } catch (error) {
      const refused = session.getState() === 'auth-failed'
      session.close()
      if (dial.unverified) {
        throw new RouteError('trust')
      }
      throw refused ? new RouteError('authorization') : error
    }
  }

  /** Relay's existing hysteresis and cutover still own a successful return probe. */
  readonly returnFromRelay = async (signal: AbortSignal): Promise<DirectReturnCandidate | null> => {
    const routes = this.controller
    if (!this.foreground || signal.aborted || routes.prefs.pinnedId || routes.snapshot().tryingId) {
      return null
    }
    const logical = this.live()
    const generation = logical.getGeneration()
    const revision = routes.prefs.revision
    const controller = new AbortController()
    this.returning?.abort()
    this.returning = controller
    const cancel = (): void => controller.abort()
    signal.addEventListener('abort', cancel, { once: true })
    try {
      const chosen = await firstVerifiedRoute<RpcClient>({
        paired: routes.paired,
        candidates: routeCandidates(routes.prefs),
        quick: true,
        probe: this.probe,
        signal: controller.signal,
        trying: (id) => {
          if (!controller.signal.aborted) {
            routes.noteAttempt(id)
          }
        },
        result: (endpoint, _elapsed, error) => {
          if (error) {
            routes.noteAttempt(null, endpoint, error.problem === 'trust' ? 'trust' : 'unreachable')
          }
        }
      })
      const session = chosen.verified.value
      return {
        session,
        isCurrent: () =>
          !controller.signal.aborted &&
          this.foreground &&
          this.logical === logical &&
          logical.getActivePath() === 'relay' &&
          logical.getGeneration() === generation &&
          routes.prefs.revision === revision &&
          !routes.prefs.pinnedId &&
          session.getState() === 'connected' &&
          session.getDirectEndpoint?.() === chosen.endpoint
      }
    } catch {
      return null
    } finally {
      signal.removeEventListener('abort', cancel)
      if (controller.signal.aborted && this.returning === controller) {
        routes.noteAttempt(null)
      }
    }
  }

  directEndpoint(): string {
    return this.controller.endpoint()
  }

  /** An unverified Tailscale suggestion must not hide the relayed copy of a LAN host. */
  reachesOffLan(hasRelay: boolean): boolean {
    const { prefs, paired, activeId } = this.controller
    if (!prefs.pinnedId && (hasRelay || isTailscaleEndpoint(paired))) {
      return true
    }
    const selected = prefs.routes.find((r) => r.id === (prefs.pinnedId ?? activeId))
    return !!selected && isTailscaleEndpoint(selected.url ?? paired)
  }

  onConnected(): void {
    this.returning = undefined
    const endpoint = this.logical?.getDirectEndpoint?.()
    const route = this.controller.prefs.routes.find(
      (r) => (r.url ?? this.controller.paired) === endpoint
    )
    if (route) {
      this.controller.connected(route.id)
    } else {
      this.controller.disconnected()
    }
    this.refresh()
  }

  setForeground(foreground: boolean, resumed?: boolean): void {
    this.foreground = foreground
    if (foreground && resumed) {
      this.onNetworkMoved(false)
    }
  }

  onNetworkMoved(changedNetwork = true): void {
    if (!this.foreground || this.logical?.getState() !== 'connected') {
      return
    }
    // A new network can expose another LAN address immediately after the last read.
    // Resuming on the same network still uses the normal refresh interval.
    void this.controller
      .refresh(changedNetwork)
      .catch(() => {})
      .then(() => {
        if (this.foreground && this.logical?.getState() === 'connected') {
          return this.controller.considerReturn()
        }
      })
  }

  refresh(): void {
    if (this.foreground && this.logical?.getState() === 'connected') {
      void this.controller.refresh().catch(() => {})
    }
  }

  cancel(): void {
    this.returning?.abort()
    this.controller.cancel()
  }

  stop(): void {
    this.cancel()
    this.logical = undefined
    this.listeners.clear()
    this.controller.dispose()
  }
}
