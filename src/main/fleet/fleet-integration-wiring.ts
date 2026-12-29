import { errorMessage } from '#shared/errors/error-message'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { wireWorkerJoin } from '../runtime/orchestration/worker-join/worker-join-wiring'
import { hostAccountIdentities } from '../runtime/agent-session/environment/host-account-identities'
import { installLocalAccountIdentities } from '../runtime/orchestration/hosts/host-logins'
import { getClaudeProfileRouter } from '../claude-accounts/profiles/routing/claude-profile-installed-router'
import { hostTrustTier } from '../runtime/orchestration/hosts/host-settings-update'
import {
  installHostLiveness,
  installHostPairing,
  installWorkerAccountTrust
} from '../runtime/orchestration/worker-accounts/worker-account-trust'
import { isServerUsable } from '../runtime/orchestration/federation/lease/runtime-federation-leases'
import {
  bindGatewayLaunchBranchForDispatch,
  revokeGatewayTokensOfDispatch
} from '../runtime/orchestration/worker-accounts/worker-account-limit-switch'
import {
  installGatewayHostPreparation,
  issueGatewayJobToken,
  revokeGatewayJobToken,
  startCredentialGatewayFromEnvironment
} from '../runtime/orchestration/hosts/credential-gateway/credential-gateway-runtime'
import {
  installGatewayGitCheckout,
  installGatewayHostDispatches
} from '../runtime/orchestration/hosts/credential-gateway/credential-gateway-host-git'
import {
  hostPairedUnder,
  installRestoringHostWork,
  gatewayGitCheckoutFor,
  gatewayHostDispatches
} from '../runtime/orchestration/hosts/credential-gateway/gateway-git-mapping'
import { installJobGatewayTokens } from '../runtime/orchestration/hosts/credential-gateway/gateway-job-env'
import { applyGatewayGitToHostProcess } from '../runtime/orchestration/hosts/credential-gateway/gateway-host-tool-config'
import { readServerLease } from '../runtime/orchestration/db/federation/federation-lease-store'
import { installGatewayClientMaterial } from '../credential-gateway/credential-gateway-host-forwarder'
import { gatewayClientMaterial } from '../runtime/orchestration/hosts/credential-gateway/gateway-client-store'
import { drainingHostIds } from '../runtime/orchestration/db/hosts/host-drain-store'
import { installFleetEventRecorder } from '../runtime/orchestration/fleet-dashboard/fleet-event-recorder'
import { installFleetTriggerSightings } from '../automations/fleet/fleet-trigger-sightings'
import { installMemberArchiveCheck } from '../runtime/orchestration/hosts/pools/host-pool-admin'
import { readHostTaskRepo } from '../runtime/orchestration/db/hosts/host-repo-store'
import { getRemoteDispatch } from '../runtime/orchestration/db/remote-owned/remote-dispatch-records'
import {
  memberWorkArchived,
  restoringTasksOnHost
} from '../runtime/rpc/methods/orchestration/worker/move/host-move-work'
import {
  onWorkerPlacedByMove,
  onWorkerSuperseded
} from '../runtime/rpc/methods/orchestration/worker/move/worker-superseded-hooks'

/** Connects the fleet pieces that live apart: the host registry's trust feeds account handouts,
 *  this coordinator's own logins feed placement's one-login-per-host check, and a worker replaced
 *  by a move loses the credential gateway tokens it was given, and the credential gateway is prepared per host (coordinator)
 *  and fed its client material (host). */
export function wireFleetPieces(
  runtime: OrcaRuntimeService,
  registerCleanup: (cleanup: () => void | Promise<void>) => void
): void {
  installWorkerAccountTrust((environmentId, peerFingerprint) =>
    hostTrustTier(runtime, environmentId, peerFingerprint)
  )
  installLocalAccountIdentities(async () =>
    hostAccountIdentities(
      await runtime.parts.host.accounts.getSnapshot(),
      () => getClaudeProfileRouter()?.systemDefaultLogin(5_000)?.email
    )
  )
  onWorkerSuperseded((db, worker) => {
    revokeGatewayTokensOfDispatch(db, worker.conversationId, worker.dispatchId)
  })
  // A worker a move placed may push only its own branch through the credential gateway.
  onWorkerPlacedByMove((db, worker) => {
    if (worker.branch) {
      bindGatewayLaunchBranchForDispatch(
        db,
        worker.conversationId,
        worker.dispatchId,
        worker.branch
      )
    }
  })
  // Coordinator: a host is handed the credential gateway only with its client certificate current and its address.
  installGatewayHostPreparation(async (environmentId, peerFingerprint) => {
    const cert = await runtime.parts.orchestration.ensureGatewayClientCert(environmentId)
    if (!cert.ok) {
      return { refused: cert.reason }
    }
    const gatewayUrl = await runtime.parts.orchestration.gatewayUrlFor(
      environmentId,
      peerFingerprint
    )
    return gatewayUrl ? { gatewayUrl } : { refused: 'No gateway address for this host.' }
  })
  // The credential gateway refuses, on every request, a host the lease says left or was lost.
  installHostLiveness((environmentId) => isServerUsable(runtime, environmentId))
  // Gateway git: scope only from the coordinator checkout the owner linked, and the host's own work.
  installGatewayGitCheckout((environmentId, hostRepo) =>
    Promise.resolve(
      gatewayGitCheckoutFor(
        runtime.parts.orchestration.getOrchestrationDb(),
        environmentId,
        hostRepo
      )
    )
  )
  installGatewayHostDispatches((environmentId) => gatewayHostDispatches(runtime, environmentId))
  // Per-request pairing check: one lease row, not the whole lease list.
  installHostPairing((environmentId, peerFingerprint) =>
    hostPairedUnder(
      (id) => readServerLease(runtime.parts.orchestration.getOrchestrationDb(), id)?.state,
      environmentId,
      peerFingerprint
    )
  )
  // The Fleet dashboard's log listens to liveness, moves, pools and placement; drains carry on.
  installFleetEventRecorder(runtime)
  // Fleet automation rules hear the same liveness, placement and settled work, dashboard on or off.
  installFleetTriggerSightings(runtime)
  resumeDrainsAfterRestart(runtime)
  // A pool member is destroyed only once its live work's newest turn is saved here.
  installMemberArchiveCheck((environmentId) => memberWorkArchived(runtime, environmentId))
  // Work being restored onto a host fetches its Task's repo, as recorded on the host it came from.
  installRestoringHostWork(async (environmentId) => {
    const db = runtime.parts.orchestration.getOrchestrationDb()
    return restoringTasksOnHost(runtime, environmentId).flatMap(({ taskId, sourceDispatchId }) => {
      const source = getRemoteDispatch(db, sourceDispatchId)?.environment_id
      const repo = source ? readHostTaskRepo(db, taskId, source) : null
      return repo ? [repo] : []
    })
  })
  installJobGatewayTokens({
    issue: (params) => issueGatewayJobToken(params),
    revoke: (jobId) => {
      revokeGatewayJobToken(jobId)
    }
  })
  // Host: its forwarder reads the client material a coordinator set at join, and Orca's own git
  // runner goes through the credential gateway once that is set.
  installGatewayClientMaterial(() => gatewayClientMaterial())
  void applyGatewayGitToHostProcess().catch((error: unknown) =>
    console.warn('[credential-gateway] host forwarder not started:', errorMessage(error))
  )
  // Machines that joined with a link dial in; this one may itself be such a worker.
  wireWorkerJoin(runtime)
  // Desktop and `orca serve` alike; off unless ORCA_CREDENTIAL_GATEWAY_LISTEN names where model traffic comes in.
  void startCredentialGatewayFromEnvironment(runtime)
    .then((stop) => stop && registerCleanup(stop))
    .catch((error: unknown) =>
      console.warn('[credential-gateway] could not start:', errorMessage(error))
    )
}

/** Loads the move path only when a drain was left running. */
function resumeDrainsAfterRestart(runtime: OrcaRuntimeService): void {
  try {
    if (drainingHostIds(runtime.parts.orchestration.getOrchestrationDb()).size === 0) {
      return
    }
  } catch {
    return
  }
  void import('../runtime/orchestration/fleet-dashboard/fleet-drain-runner')
    .then(({ resumeHostDrains }) => resumeHostDrains(runtime))
    .catch((error: unknown) => console.warn('[fleet] could not resume host drains', error))
}
