import { createHash } from 'node:crypto'
import {
  workerAccountAgentOf,
  WORKER_ACCOUNT_SELECTED,
  type AccountGrantPutParamsValue,
  type WorkerAccountAgent,
  type WorkerAccountGrantRefValue
} from '../../../../shared/orchestration/worker-accounts/worker-account-grant'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { OrchestrationError } from '../orchestration-error'
import { workerAccountCandidates } from './worker-account-candidates'
import { pickWorkerAccount } from './worker-account-pick'
import { recordWorkerAccountHandout } from './worker-account-handouts'
import { rememberWorkerAccountsSnapshot } from './worker-account-room'
import { hostMayUseCoordinatorAccounts, hostMaySwitchGatewayAccounts } from './worker-account-trust'
import {
  getCredentialGateway,
  gatewayHostAddress
} from '../../../credential-gateway/credential-gateway-runtime'
import { gatewayGitCheckoutFor } from '../../../credential-gateway/credential-gateway-host-git'
import { gitScopeFromCheckout } from '../../../credential-gateway/credential-gateway-git-scope'
import type { CredentialGatewayGitScope } from '../../../credential-gateway/credential-gateway-launch-tokens'
import type { WorkerReviewPolicyValue } from '../../../../shared/orchestration/worker-accounts/worker-review-policy'
import type { OrchestrationEntryCaller } from '../addressing/orchestration-caller-identity'
import { resolveDispatchCallerWorktreeId } from '../../rpc/methods/orchestration/orchestration-caller-workspace'
import { ORCHESTRATION_WORKER_ACCOUNT_GRANT_RUNTIME_CAPABILITY } from '../../../../shared/orchestration/orchestration-runtime-capabilities'
import type { OrchestrationWorkerServer } from '../federation/environment-transport'
import type { RemoteRunLinkRow } from '../db/remote-owned/remote-run-links'
import { callRemoteOwnedServer } from '../federation/remote-owned/remote-owned-calls'
import { serverSupports } from '../federation/remote-owned/remote-owned-server-capability'
import { isWorkerFleetOn, refuseWhenWorkerFleetOff } from '../federation/worker-fleet-switch'
import { gatewayGrantRefusal } from './worker-account-gateway-refusal'

const GRANT_PUT_TIMEOUT_MS = 15_000

export type SendGrant = (params: AccountGrantPutParamsValue, timeoutMs: number) => Promise<unknown>

/** Why a start without --account runs on its host's own login instead of the selected account. */
export type OwnLoginReason = (why: string) => void

/** Give a paired worker a scoped gateway grant or leave it on its own account. */
export async function grantWorkerAccountOnServer(args: {
  runtime: Pick<OrcaRuntimeService, 'getAccountsSnapshot'>
  params: { account?: string; agent?: string }
  serverName: string
  grantId: string
  hostMayUseGateway: boolean
  serverTakesGrants: boolean
  gateway?: GatewayIssuer
  send: SendGrant
  onOwnLogin?: OwnLoginReason
}): Promise<WorkerAccountGrantRefValue | undefined> {
  const { account } = args.params
  const agent = workerAccountAgentOf(args.params.agent)
  if (!agent) {
    if (account !== undefined) {
      throw refusal('--account with --on needs --agent claude, claude-agent-teams or codex.')
    }
    return undefined
  }
  if (args.gateway && args.serverTakesGrants) {
    return grantGatewayLaunch({ ...args, agent, gateway: args.gateway })
  }
  if (account !== undefined) {
    throw refusal(`${args.serverName} needs a compatible credential gateway to use --account.`)
  }
  args.onOwnLogin?.(
    args.gateway
      ? `${args.serverName} takes no account grants (an older Orca)`
      : "this computer's credential gateway is not running"
  )
  return undefined
}

/** The credential gateway path: the host gets a per-launch token and the credential gateway's address, never a login. */
export async function grantGatewayLaunch(args: {
  runtime: Pick<OrcaRuntimeService, 'getAccountsSnapshot'>
  params: { account?: string }
  agent: WorkerAccountAgent
  serverName: string
  grantId: string
  hostMayUseGateway: boolean
  gateway: GatewayIssuer
  send: SendGrant
  onOwnLogin?: OwnLoginReason
}): Promise<WorkerAccountGrantRefValue | undefined> {
  if (!args.hostMayUseGateway) {
    if (args.params.account !== undefined) {
      throw refusal(`${args.serverName} may not run agents on this computer's accounts.`)
    }
    args.onOwnLogin?.(`${args.serverName}'s trust does not let it use this computer's accounts`)
    return undefined
  }
  const choice = args.params.account ?? WORKER_ACCOUNT_SELECTED
  const pick = pickWorkerAccount(
    choice,
    workerAccountCandidates(
      rememberWorkerAccountsSnapshot(await args.runtime.getAccountsSnapshot()),
      args.agent,
      () => false
    )
  )
  if (pick.kind === 'refused') {
    throw refusal(pick.reason)
  }
  // System default is this coordinator's own CLI login, which the credential gateway can use as well.
  const accountId = pick.kind === 'account' ? pick.accountId : null
  const issued = await args.gateway(args.agent, accountId, args.grantId, {
    followsSelected: choice === WORKER_ACCOUNT_SELECTED
  })
  if ('refused' in issued) {
    if (args.params.account !== undefined) {
      throw refusal(`${args.serverName} cannot use this computer's accounts: ${issued.refused}`)
    }
    args.onOwnLogin?.(`the credential gateway refused it: ${issued.refused}`)
    return undefined
  }
  const { token, gatewayUrl, revoke } = issued
  const ref: WorkerAccountGrantRefValue = {
    grantId: args.grantId,
    agent: args.agent,
    accountId: accountId ?? GATEWAY_SYSTEM_ACCOUNT
  }
  try {
    await args.send(
      { ...ref, credential: { kind: 'credential-gateway-launch', token, gatewayUrl } },
      GRANT_PUT_TIMEOUT_MS
    )
  } catch (error) {
    // Undelivered, so nobody may ever present it.
    revoke()
    throw gatewayGrantRefusal(args.serverName, error)
  }
  return ref
}

export type GatewayIssuer = (
  agent: WorkerAccountAgent,
  accountId: string | null,
  grantId: string,
  options?: { followsSelected?: boolean }
) => Promise<{ token: string; gatewayUrl: string; revoke: () => void } | { refused: string }>

/** The account id a gateway grant names for the coordinator's own CLI login. */
export const GATEWAY_SYSTEM_ACCOUNT = 'system'

function refusal(message: string): OrchestrationError {
  return new OrchestrationError('invalid_argument', `${message} No effects were applied.`, {
    effectsApplied: false
  })
}

/**
 * The account fields a remote-owned start sends: the grant, and `account` cleared, so the server
 * never picks from its own list on this Orca's behalf.
 */
export async function grantRemoteOwnedWorkerAccount(
  runtime: OrcaRuntimeService,
  server: OrchestrationWorkerServer,
  link: RemoteRunLinkRow,
  params: GatewayStartParams,
  requestKey: string,
  caller?: OrchestrationEntryCaller,
  review?: ReviewHandout
): Promise<{
  account: undefined
  accountGrant?: WorkerAccountGrantRefValue
  review?: WorkerReviewPolicyValue
  /** For the receipt: the account the worker runs on, or why it runs on its host's own login. */
  accountNote?: string
}> {
  const gitScope = await gatewayGitScopeFor(runtime, server.environmentId, params, caller)
  const serverTakesGrants = await serverSupports(
    runtime,
    server,
    ORCHESTRATION_WORKER_ACCOUNT_GRANT_RUNTIME_CAPABILITY
  )
  const send: SendGrant = (grant, timeoutMs) =>
    callRemoteOwnedServer(runtime, link, {
      method: 'orchestration.accountGrantPut',
      params: grant,
      timeoutMs,
      whileLink: ['open']
    })
  // Off: no login or gateway grant leaves this Orca; an explicit --account says why.
  const fleetOn = isWorkerFleetOn(runtime)
  if (!fleetOn && params.account !== undefined) {
    refuseWhenWorkerFleetOff(runtime, '--account')
  }
  let ownLogin: string | undefined = fleetOn ? undefined : 'Fleet is off on this computer'
  const accountGrant = !fleetOn
    ? undefined
    : await grantWorkerAccountOnServer({
        runtime,
        params,
        serverName: server.name,
        grantId: grantIdFor(requestKey),
        hostMayUseGateway: hostMayUseCoordinatorAccounts(
          server.environmentId,
          server.peerFingerprint
        ),
        gateway: gatewayIssuer(
          gitScope,
          server.environmentId,
          server.peerFingerprint,
          hostMaySwitchGatewayAccounts(server.environmentId, server.peerFingerprint)
        ),
        serverTakesGrants,
        send,
        onOwnLogin: (why) => {
          ownLogin = why
        }
      })
  if (accountGrant) {
    recordWorkerAccountHandout(runtime.getOrchestrationDb(), {
      grant_id: accountGrant.grantId,
      conversation_id: link.conversation_id,
      account_id: accountGrant.accountId,
      dispatch_id: null
    })
  }
  const policy = review ? await review({ gitScope, serverTakesGrants, send }) : null
  const agent = workerAccountAgentOf(params.agent)
  const accountNote = accountGrant
    ? receiptAccountNote(accountGrant, params.account)
    : agent && ownLogin
      ? `Runs on ${server.name}'s own ${agent} login, not this computer's selected account: ${ownLogin}.`
      : undefined
  return {
    account: undefined,
    ...(accountGrant ? { accountGrant } : {}),
    ...(policy ? { review: policy } : {}),
    ...(accountNote ? { accountNote } : {})
  }
}

function receiptAccountNote(
  grant: WorkerAccountGrantRefValue,
  request: string | undefined
): string {
  const account =
    grant.accountId === GATEWAY_SYSTEM_ACCOUNT
      ? "this computer's System default login"
      : `this computer's ${grant.agent} account ${grant.accountId}`
  return (request ?? WORKER_ACCOUNT_SELECTED) === WORKER_ACCOUNT_SELECTED
    ? `Runs on ${account} through the credential gateway, and follows your selected account when you switch.`
    : `Runs on ${account} through the credential gateway, and stays on it when you switch.`
}

/** The review policy and grants for a start (worker-review-grants), handed in by the start so this
 *  module never depends on it. Null: the workspace is not opted in. */
export type ReviewHandout = (args: {
  gitScope: CredentialGatewayGitScope | null
  serverTakesGrants: boolean
  send: SendGrant
}) => Promise<WorkerReviewPolicyValue | null>

/** Issues gateway tokens for launches on `environmentId` while the credential gateway runs; undefined otherwise. */
export function gatewayIssuer(
  gitScope: CredentialGatewayGitScope | null,
  environmentId: string,
  peerFingerprint: string,
  ownerTier: boolean
): GatewayIssuer | undefined {
  const gateway = getCredentialGateway()
  if (!gateway) {
    return undefined
  }
  return async (agent, accountId, grantId, options) => {
    // The host's own gateway address, with its client certificate made current first.
    const address = await gatewayHostAddress(environmentId, peerFingerprint)
    if ('refused' in address) {
      return address
    }
    const token = gateway.tokens.issue({
      agent,
      accountId,
      environmentId,
      dispatchId: null,
      grantId,
      peerFingerprint,
      git: gitScope,
      // Only an owner-tier host's launch may move to another account on a usage limit.
      mayUseAccounts: ownerTier ? 'any' : accountId === null ? [] : [accountId],
      followsSelected: options?.followsSelected === true
    })
    return { token, gatewayUrl: address.gatewayUrl, revoke: () => gateway.tokens.revoke(token) }
  }
}

type GatewayStartParams = {
  account?: string
  agent?: string
  from?: string
  worktree?: string
  repo?: string
  baseBranch?: string
}

/**
 * The repositories a launch may use through the credential gateway, from the coordinator's own checkout of the
 * Task's project, never from the host: the caller's workspace for a new child, otherwise the
 * checkout the host registry maps the host's repository to. Null: no git for that launch.
 */
async function gatewayGitScopeFor(
  runtime: OrcaRuntimeService,
  environmentId: string,
  params: GatewayStartParams,
  caller: OrchestrationEntryCaller | undefined
): Promise<CredentialGatewayGitScope | null> {
  if (!getCredentialGateway()) {
    return null
  }
  let checkout: string | null = null
  // A peer's workspace is on its own host: only the registry may name the coordinator's checkout.
  if (params.worktree === 'new-child' && params.from && caller?.kind !== 'peer') {
    const callerId = await resolveDispatchCallerWorktreeId(runtime, params.from, caller).catch(
      () => null
    )
    checkout = callerId?.split('::')[1] ?? null
  } else if (params.repo) {
    checkout = await gatewayGitCheckoutFor(environmentId, params.repo)
  }
  return checkout ? gitScopeFromCheckout(checkout, { baseBranch: params.baseBranch }) : null
}

export function grantIdFor(requestKey: string): string {
  return `grant-${createHash('sha256').update(`grant\n${requestKey}`).digest('hex').slice(0, 32)}`
}
