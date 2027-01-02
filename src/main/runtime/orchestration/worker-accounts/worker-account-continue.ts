import { createHash } from 'node:crypto'
import type { OrcaRuntimeService } from '../../orca-runtime'
import {
  isWorkerAccountAgent,
  type AccountGrantPutParamsValue
} from '#shared/orchestration/worker-accounts/worker-account-grant'
import {
  bindGatewayLaunchBranch,
  getCredentialGateway
} from '../hosts/credential-gateway/credential-gateway-runtime'
import type { OrchestrationDb } from '../db/orchestration-db'
import { getRemoteDispatch } from '../db/remote-owned/remote-dispatch-records'
import { getRemoteRunLink } from '../db/remote-owned/remote-run-links'
import { callRemoteOwnedServer } from '../federation/remote-owned/remote-owned-calls'
import { isWorkerFleetOn } from '../federation/worker-fleet-switch'
import { workerGatewayGrantIds } from '../fleet-dashboard/fleet-worker-accounts'
import { OrchestrationError } from '../orchestration-error'
import { gatewayIssuer, grantGatewayLaunch } from './worker-account-grant-send'
import { recordWorkerAccountHandout } from './worker-account-handouts'
import { hostMayUseCoordinatorAccounts, hostMaySwitchGatewayAccounts } from './worker-account-trust'

// Past the host's own reopen wait (90 s), so a slow resume still answers.
const SWITCH_TIMEOUT_MS = 150_000

function refused(message: string): OrchestrationError {
  return new OrchestrationError('invalid_argument', `${message} No effects were applied.`, {
    effectsApplied: false
  })
}

/** The rest the worker's latest usage-limit report was about: a switch moves only a worker still there. */
function usageLimitRest(db: OrchestrationDb, dispatchId: string): number | null {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SELECT names exactly this column.
  const row = db.db
    .prepare(
      `SELECT json_extract(payload, '$.restGeneration') AS rest FROM messages
       WHERE json_valid(payload) AND json_extract(payload, '$.dispatchId') = ?
         AND json_extract(payload, '$.failureKind') = 'usageLimitReached'
       ORDER BY sequence DESC LIMIT 1`
    )
    .get(dispatchId) as { rest: unknown } | undefined
  return typeof row?.rest === 'number' ? row.rest : null
}

/**
 * "Continue on <account>": a worker on another host stopped at its account's usage limit resumes
 * its conversation on `accountId` (kept there, not following the selection), and redoes the turn
 * the limit cut. Only for a worker this coordinator lent an account to through its gateway.
 */
export async function continueWorkerOnAccount(
  runtime: OrcaRuntimeService,
  params: { dispatch: string; account: string }
): Promise<{ state: string }> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const gateway = getCredentialGateway()
  const dispatch = getRemoteDispatch(db, params.dispatch)
  const link = dispatch ? getRemoteRunLink(db, dispatch.conversation_id) : undefined
  if (!isWorkerFleetOn(runtime) || !gateway || !dispatch || link?.state !== 'open') {
    throw refused(
      `Worker ${params.dispatch} runs on no account this computer lends through its credential gateway.`
    )
  }
  const current = gateway.tokens.launchesOfGrants(workerGatewayGrantIds(db, params.dispatch))[0]
  if (!current?.grantId || !isWorkerAccountAgent(current.agent)) {
    throw refused(`Worker ${params.dispatch} has no live gateway launch here.`)
  }
  if (current.accountId === params.account) {
    throw refused(`Worker ${params.dispatch} already runs on that account.`)
  }
  const rest = usageLimitRest(db, params.dispatch)
  if (rest === null) {
    throw refused(
      `Worker ${params.dispatch} has not reported a usage-limit stop yet; try again shortly.`
    )
  }
  const server = await runtime.parts.orchestration.resolveOrchestrationWorkerServer(
    link.environment_id
  )
  const issuer = gatewayIssuer(
    current.git,
    server.environmentId,
    server.peerFingerprint,
    hostMaySwitchGatewayAccounts(server.environmentId, server.peerFingerprint)
  )
  if (!issuer) {
    throw refused("This computer's credential gateway is not running.")
  }
  const grantId = `grant-${createHash('sha256')
    .update(`continue\n${params.dispatch}\n${params.account}\n${rest}`)
    .digest('hex')
    .slice(0, 32)}`
  let grant: AccountGrantPutParamsValue | null = null
  const ref = await grantGatewayLaunch({
    runtime,
    params: { account: params.account },
    agent: current.agent,
    serverName: server.name,
    grantId,
    hostMayUseGateway: hostMayUseCoordinatorAccounts(server.environmentId, server.peerFingerprint),
    gateway: issuer,
    // The grant travels inside the switch, which puts it only for a worker still at that stop.
    send: async (put) => {
      grant = put
    }
  })
  if (!ref || !grant) {
    throw refused(`${server.name} cannot use this computer's accounts now.`)
  }
  // Recorded first, so a stop or settle of the worker revokes this grant too.
  recordWorkerAccountHandout(db, {
    grant_id: grantId,
    conversation_id: dispatch.conversation_id,
    account_id: ref.accountId,
    dispatch_id: params.dispatch
  })
  if (current.branch) {
    bindGatewayLaunchBranch([grantId], current.branch, {
      dispatchId: params.dispatch,
      taskId: dispatch.task_id
    })
  }
  const answer = await callRemoteOwnedServer(runtime, link, {
    method: 'orchestration.workerAccountSwitch',
    params: {
      dispatchId: params.dispatch,
      expectedGrantId: current.grantId,
      expectedRestGeneration: rest,
      grant
    },
    timeoutMs: SWITCH_TIMEOUT_MS,
    whileLink: ['open']
  }).catch((error: unknown) => {
    // An unknown outcome keeps the grant: the host may have switched; a stop or settle revokes it.
    const data = error instanceof OrchestrationError ? error.data : undefined
    if (
      typeof data === 'object' &&
      data !== null &&
      'effectsApplied' in data &&
      !data.effectsApplied
    ) {
      gateway.tokens.revokeGrant(grantId)
    }
    throw error
  })
  const state =
    answer && typeof answer === 'object' && 'state' in answer && typeof answer.state === 'string'
      ? answer.state
      : 'failed'
  // The worker now presents the new grant; the old one stays unused, so it ends.
  gateway.tokens.revokeGrant(state === 'switched' ? current.grantId : grantId)
  return { state }
}
