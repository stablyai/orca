import type { OrcaRuntimeService } from '../../orca-runtime'
import type { OrchestrationWorkerServer } from '../federation/environment-transport'
import type { HostPlacementPin } from '../db/hosts/host-placement-store'
import { OrchestrationError } from '../orchestration-error'
import {
  reportsLogins,
  missingOwnLoginRefusal,
  namedHostLoginRefusal
} from '#shared/orchestration/hosts/host-agent-fit'
import { readHostLeaseStates } from './host-lease-states'
import { rememberPairing } from './credential-gateway/gateway-git-mapping'
import { listRegisteredHosts } from './host-registry'
import { readLocalLogins } from './host-logins'
import { hostSettings } from '../db/hosts/host-registry-store'
import { getCredentialGateway } from './credential-gateway/credential-gateway-runtime'
import { hostMayUseCoordinatorAccounts } from '../worker-accounts/worker-account-trust'
import { isWorkerFleetOn } from '../federation/worker-fleet-switch'

function refused(message: string): OrchestrationError {
  return new OrchestrationError('placement_refused', `${message} No effects were applied.`, {
    effectsApplied: false
  })
}

/**
 * A worker named to a host (`worker-start --on <host>`, `worker-move --to <host>`) needs its trust
 * above none: a new or re-paired host starts at none until a person raises it. This Orca (`local`)
 * is owner. Selector placement refuses such hosts in its filter; helpers and host jobs are not gated.
 */
export function refuseUntrustedHost(
  runtime: {
    parts: {
      orchestration: Pick<OrcaRuntimeService['parts']['orchestration'], 'getOrchestrationDb'>
    }
  },
  server: Pick<OrchestrationWorkerServer, 'environmentId' | 'name' | 'peerFingerprint'>
): void {
  if (
    hostSettings(
      runtime.parts.orchestration.getOrchestrationDb(),
      server.environmentId,
      server.peerFingerprint
    ).trust === 'none'
  ) {
    throw refused(
      `${server.name} is at trust none; raise its trust to restricted in the Fleet view before work runs there.`
    )
  }
}

/** The host takes this coordinator's accounts through its running gateway: a start there without
 *  `--account` runs on the selected account instead of needing a login of the host's own. */
export function hostLendsSelectedAccount(
  runtime: OrcaRuntimeService,
  server: Pick<OrchestrationWorkerServer, 'environmentId' | 'peerFingerprint'>
): boolean {
  return (
    coordinatorGatewayLends(runtime) &&
    hostMayUseCoordinatorAccounts(server.environmentId, server.peerFingerprint)
  )
}

/** The gateway serves this coordinator's selected account to hosts whose trust allows it. */
export function coordinatorGatewayLends(runtime: OrcaRuntimeService): boolean {
  return isWorkerFleetOn(runtime) && getCredentialGateway() !== null
}

/**
 * The last check before a start is sent to a server, whatever chose it: the server must still be
 * the pairing a retried request was pinned to, must not have left the fleet, and (when named
 * directly for an agent that reports logins) must not share that login with another host.
 */
export async function checkStartTarget(
  runtime: OrcaRuntimeService,
  selector: string,
  options: {
    pin?: HostPlacementPin
    agent?: string | null
    refuseUntrusted?: boolean
    /** The agent runs on a coordinator account (through the gateway), not a login of the host's. */
    viaCoordinatorAccount?: boolean
  }
): Promise<OrchestrationWorkerServer> {
  const server = await runtime.parts.orchestration.resolveOrchestrationWorkerServer(selector)
  rememberPairing(server.environmentId, server.peerFingerprint)
  if (options.pin && options.pin.peerFingerprint !== server.peerFingerprint) {
    throw refused(
      `This request was placed on ${server.name} under an earlier pairing; check it there with \`orca orchestration request-show --on ${server.name}\` before starting it again with a new request.`
    )
  }
  if (readHostLeaseStates(runtime).get(server.environmentId) === 'left') {
    throw refused(
      `${server.name} has left the fleet; bring it back with server-back before starting work there.`
    )
  }
  if (options.refuseUntrusted) {
    refuseUntrustedHost(runtime, server)
  }
  const agent = options.agent
  if (agent && reportsLogins(agent)) {
    const [hosts, coordinatorLogins] = await Promise.all([
      listRegisteredHosts(runtime, { refresh: 'never', logins: true }),
      readLocalLogins()
    ])
    const host = hosts.find((h) => h.environmentId === server.environmentId)
    const why = host && namedHostLoginRefusal(host, agent, hosts, coordinatorLogins)
    if (why) {
      throw refused(`${server.name} ${why}; remove that login there or start on another host.`)
    }
    const lent = options.viaCoordinatorAccount === true || hostLendsSelectedAccount(runtime, server)
    const noLogin = host && missingOwnLoginRefusal(host, agent, lent)
    if (noLogin) {
      throw refused(`${server.name} ${noLogin}.`)
    }
  }
  return server
}
