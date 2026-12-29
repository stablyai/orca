import { join } from 'node:path'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { getClaudeProfileRouter } from '../../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { getSystemCodexHomePath } from '../../../../codex/configuration/homes/codex-home-paths'
import {
  noteAccountExhausted,
  workerAccountCandidates
} from '../../worker-accounts/worker-account-candidates'
import { pickWorkerAccount } from '../../worker-accounts/worker-account-pick'
import {
  rememberWorkerAccountsSnapshot,
  type AccountsSnapshotRuntime
} from '../../worker-accounts/worker-account-room'
import {
  hostIsPresentAs,
  hostMayUseGatewayNow,
  hostMaySwitchGatewayAccounts
} from '../../worker-accounts/worker-account-trust'
import { WORKER_ACCOUNT_SPREAD } from '#shared/orchestration/worker-accounts/worker-account-grant'
import { CredentialGatewayAccounting } from '../../../../credential-gateway/credential-gateway-accounting'
import {
  credentialGatewayEnv,
  credentialGatewayTls
} from '../../../../credential-gateway/credential-gateway-env'
import { parseCredentialGatewayListenList } from '../../../../credential-gateway/credential-gateway-listen'
import { gatewaySourceGuardFromEnv } from '../../../../credential-gateway/credential-gateway-sources'
import { hostGitReadScope, gatewayReadScopeOfCheckout } from './credential-gateway-host-git'
import {
  loadCredentialGatewayUsage,
  saveCredentialGatewayUsage
} from './credential-gateway-usage-store'
import {
  addGatewayUsageDay,
  gatewayUsageDay,
  gatewayUsageOrigin
} from './credential-gateway-usage-daily'
import {
  deleteStoredGatewayLaunches,
  credentialGatewayLaunchStore
} from './credential-gateway-launch-store'
import { forgetIssuedGatewayCert } from '../../db/hosts/host-gateway-cert-store'
import { currentGatewayCertificatePeer } from './gateway-client-authorization'
import type { CredentialGatewayAccountHome } from '../../../../credential-gateway/credential-gateway-credentials'
import {
  CredentialGatewayLaunchTokens,
  type CredentialGatewayLaunch
} from '../../../../credential-gateway/credential-gateway-launch-tokens'
import type { CredentialGatewayAgent } from '../../../../credential-gateway/credential-gateway-routes'
import { followGatewaySelection } from './credential-gateway-selection-follow'
import {
  startCredentialGatewayServer,
  type CredentialGatewayServer,
  type CredentialGatewayServerDeps
} from '../../../../credential-gateway/credential-gateway-server'

// ORCA_CREDENTIAL_GATEWAY_LISTEN: `host:port[,host:port]` the gateway listens on (tailnet and LAN);
// unset, no gateway. ORCA_CREDENTIAL_GATEWAY_OWNS_REFRESH=1: the coordinator's own agents use it too,
// so it alone refreshes logins.

// A wildcard would expose the credential gateway on every interface; it must name the tailnet or LAN address.
type GatewayRuntime = AccountsSnapshotRuntime & {
  parts: { host: Pick<OrcaRuntimeService['parts']['host'], 'requireStore'> }
} & {
  parts: {
    orchestration: Pick<
      OrcaRuntimeService['parts']['orchestration'],
      'getOrchestrationDb' | 'resolveOrchestrationWorkerServer'
    >
  }
}

export type ActiveCredentialGateway = {
  servers: readonly CredentialGatewayServer[]
  /** The address handed to hosts: the first listen address (the tailnet one) until placement's
   *  registry says which address each host reaches. */
  url: string
  tokens: CredentialGatewayLaunchTokens
  accounting: CredentialGatewayAccounting
}

let active: ActiveCredentialGateway | null = null

/** Before a host is handed a gateway grant: its gateway address, and its client certificate made
 *  current; a refusal when it cannot have one. */
export type GatewayHostPreparation = (
  environmentId: string,
  peerFingerprint: string
) => Promise<{ gatewayUrl: string } | { refused: string }>

// Until the host registry installs its own, every host gets the credential gateway's first address as it is.
let prepareGatewayHost: GatewayHostPreparation | null = null

export function installGatewayHostPreparation(prepare: GatewayHostPreparation | null): void {
  prepareGatewayHost = prepare
}

export async function gatewayHostAddress(
  environmentId: string,
  peerFingerprint: string
): Promise<{ gatewayUrl: string } | { refused: string }> {
  if (!active) {
    return { refused: 'The credential gateway is not running.' }
  }
  return prepareGatewayHost
    ? prepareGatewayHost(environmentId, peerFingerprint)
    : { gatewayUrl: active.url }
}

/** The running gateway, for launches that issue tokens and for usage reads; null when it is off. */
export function getCredentialGateway(): ActiveCredentialGateway | null {
  return active
}

/** Where an account's login lives on this coordinator; null System default means the CLI's own. */
export function credentialGatewayAccountHome(
  runtime: { parts: { host: Pick<OrcaRuntimeService['parts']['host'], 'requireStore'> } },
  agent: CredentialGatewayAgent,
  accountId: string | null
): CredentialGatewayAccountHome | null {
  if (agent === 'claude') {
    const router = getClaudeProfileRouter()
    if (!router) {
      return null
    }
    if (accountId === null || router.coveredBySystemDefault(accountId)) {
      return { agent, accountId, home: router.systemDefaultHome() }
    }
    return router.savedAccount(accountId)
      ? { agent, accountId, home: router.accountHome(accountId) }
      : null
  }
  if (accountId === null) {
    return { agent, accountId, home: getSystemCodexHomePath() }
  }
  const account = runtime.parts.host
    .requireStore()
    .getSettings()
    .codexManagedAccounts?.find((saved) => saved.id === accountId)
  return account && account.managedHomeRuntime !== 'wsl'
    ? { agent, accountId, home: account.managedHomePath }
    : null
}

/** On a usage limit: the saved account with the most usage left by this coordinator's readings. */
async function nextGatewayAccount(
  runtime: GatewayRuntime,
  launch: CredentialGatewayLaunch,
  resetsAt: number | null
): Promise<string | undefined> {
  if (launch.accountId === null || launch.agent === 'job') {
    return undefined
  }
  noteAccountExhausted(launch.accountId, resetsAt)
  const snapshot = rememberWorkerAccountsSnapshot(await runtime.parts.host.accounts.getSnapshot())
  const allowed = launch.mayUseAccounts
  const candidates = workerAccountCandidates(snapshot, launch.agent, () => false).filter(
    (candidate) => allowed === 'any' || allowed.includes(candidate.accountId)
  )
  const pick = pickWorkerAccount(WORKER_ACCOUNT_SPREAD, candidates)
  // A pick that only waits on a reset, or the same account, leaves the limit to the agent.
  return pick.kind === 'account' &&
    pick.exhaustedUntil === undefined &&
    pick.accountId !== launch.accountId
    ? pick.accountId
    : undefined
}

const LOGIN_WAITING_WARNING_MS = 30 * 60_000

/** Says, once per account per half hour, that remote work waits on a login only a refresh revives. */
function loginWaitingWarning(): (account: CredentialGatewayAccountHome) => void {
  const warned = new Map<string, number>()
  return (account) => {
    const key = `${account.agent}\n${account.accountId ?? ''}`
    const now = Date.now()
    if (now - (warned.get(key) ?? 0) < LOGIN_WAITING_WARNING_MS) {
      return
    }
    warned.set(key, now)
    console.warn(
      `[credential-gateway] the ${account.agent} login of account ${account.accountId ?? 'System default'} expired; remote work on it waits until an agent on this computer renews it`
    )
  }
}

/** Starts the credential gateway when the coordinator is configured for it; returns its stop, or null. */
export async function startCredentialGatewayFromEnvironment(
  runtime: GatewayRuntime,
  env: NodeJS.ProcessEnv = process.env
): Promise<(() => Promise<void>) | null> {
  const listen = parseCredentialGatewayListenList(
    credentialGatewayEnv('ORCA_CREDENTIAL_GATEWAY_LISTEN', env)
  )
  if (!listen || active) {
    return null
  }
  const tls = await credentialGatewayTls(env)
  if (!tls) {
    console.warn(
      '[credential-gateway] not started: mutual TLS requires ORCA_CREDENTIAL_GATEWAY_TLS_*'
    )
    return null
  }
  if (process.platform === 'darwin') {
    // There Claude keeps its login in the Keychain, which the credential gateway does not read.
    console.warn(
      '[credential-gateway] not started: a macOS coordinator keeps Claude logins in the Keychain'
    )
    return null
  }
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const tokens = new CredentialGatewayLaunchTokens(credentialGatewayLaunchStore(db))
  const saved = loadCredentialGatewayUsage(db)
  // Limits seen before a restart still hold back their accounts until they reset.
  for (const row of saved) {
    if (row.accountId !== null && row.limitedUntil !== null && row.limitedUntil > Date.now()) {
      noteAccountExhausted(row.accountId, row.limitedUntil)
    }
  }
  const accounting = new CredentialGatewayAccounting(
    saved,
    (row) => saveCredentialGatewayUsage(db, row),
    (request) =>
      addGatewayUsageDay(db, {
        day: gatewayUsageDay(request.at),
        agent: request.agent,
        accountId: request.accountId ?? '',
        origin: gatewayUsageOrigin(request.grantId),
        requests: 1,
        ...request.counts,
        limited: request.limited ? 1 : 0
      })
  )
  const sourceAllowed = gatewaySourceGuardFromEnv(env)
  if (sourceAllowed === null) {
    return null
  }
  const deps: CredentialGatewayServerDeps = {
    ...(sourceAllowed ? { sourceAllowed } : {}),
    gitMirrorRoot: join(getAppEnvironment().getPath('userData'), 'credential-gateway-git'),
    tls,
    tokens,
    accounting,
    ownsRefresh: credentialGatewayEnv('ORCA_CREDENTIAL_GATEWAY_OWNS_REFRESH', env) === '1',
    accountHome: (agent, accountId) => credentialGatewayAccountHome(runtime, agent, accountId),
    onUsageLimit: (launch, resetsAt) => nextGatewayAccount(runtime, launch, resetsAt),
    // Checked on every request: a host whose trust dropped, or that left or was lost, stops at once.
    // A job token uses no account, so a host without account trust may still fetch its job's code.
    peerForCertificate: (environmentId, fingerprint) =>
      currentGatewayCertificatePeer(runtime, environmentId, fingerprint),
    launchAllowed: (launch) =>
      launch.environmentId !== null &&
      launch.peerFingerprint !== null &&
      (launch.agent === 'job'
        ? hostIsPresentAs(launch.environmentId, launch.peerFingerprint)
        : hostMayUseGatewayNow(launch.environmentId, launch.peerFingerprint) &&
          (launch.mayUseAccounts !== 'any' ||
            hostMaySwitchGatewayAccounts(launch.environmentId, launch.peerFingerprint))),
    hostGitReadScope,
    onLoginWaiting: loginWaitingWarning(),
    log: (line) => console.info('[credential-gateway]', line)
  }
  // One server per address (tailnet for paired machines, LAN for pods), one set of tokens.
  const started = await Promise.allSettled(
    listen.map((address) => startCredentialGatewayServer(address, deps))
  )
  const servers = started.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []))
  const failed = started.find((result) => result.status === 'rejected')
  if (failed) {
    // All or none: a gateway on only some of its addresses would leave some hosts unanswered.
    await Promise.all(servers.map((server) => server.close()))
    throw failed.reason
  }
  active = { servers, url: servers[0].url, tokens, accounting }
  console.info('[credential-gateway] listening', servers.map((server) => server.url).join(', '))
  const stopFollowing = followGatewaySelection(runtime, tokens, (line) =>
    console.info('[credential-gateway]', line)
  )
  return async () => {
    stopFollowing()
    active = null
    await Promise.all(servers.map((server) => server.close()))
  }
}

/** A removed host's launches end, whether or not the credential gateway runs right now. */
export function revokeGatewayLaunchesOfEnvironment(
  runtime: {
    parts: {
      orchestration: Pick<OrcaRuntimeService['parts']['orchestration'], 'getOrchestrationDb'>
    }
  },
  environmentId: string
): number {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  forgetIssuedGatewayCert(db, environmentId)
  return active
    ? active.tokens.revokeEnvironment(environmentId)
    : deleteStoredGatewayLaunches(db, { environmentId })
}

/** The worker's branch for its gateway launches: a git push from it may update only that branch.
 *  Called once the host reports the worktree's branch (a start receipt, or a move's restoredBranch). */
export function bindGatewayLaunchBranch(
  grantIds: readonly string[],
  branch: string,
  owner: { dispatchId: string; taskId: string } | null = null
): number {
  const gateway = active
  return gateway
    ? grantIds.reduce(
        (bound, grantId) => bound + gateway.tokens.bindBranch(grantId, branch, owner),
        0
      )
    : 0
}

/**
 * A gateway token for one command job on a host (job-start): fetches of the job's project and package
 * downloads only, no model, no account, no push. `repo` is this coordinator's checkout the job's
 * repository is linked to; null gives package downloads only. Revoked when the job ends.
 */
export async function issueGatewayJobToken(params: {
  environmentId: string
  peerFingerprint: string
  jobId: string
  repo: string | null
}): Promise<{ token: string; gatewayUrl: string } | { refused: string }> {
  const gateway = active
  if (!gateway) {
    return { refused: 'The credential gateway is not running.' }
  }
  const git = params.repo ? await gatewayReadScopeOfCheckout(params.repo) : null
  const address = await gatewayHostAddress(params.environmentId, params.peerFingerprint)
  if ('refused' in address) {
    return address
  }
  const token = gateway.tokens.issue({
    agent: 'job',
    accountId: null,
    environmentId: params.environmentId,
    dispatchId: null,
    grantId: gatewayJobGrantId(params.jobId),
    peerFingerprint: params.peerFingerprint,
    mayUseAccounts: [],
    git
  })
  return { token, gatewayUrl: address.gatewayUrl }
}

function gatewayJobGrantId(jobId: string): string {
  return `job:${jobId}`
}

export function revokeGatewayJobToken(jobId: string): number {
  return active?.tokens.revokeGrant(gatewayJobGrantId(jobId)) ?? 0
}
