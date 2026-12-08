import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { createHash } from 'node:crypto'
import { readClaudeWorkerToken } from '../../../claude-accounts/worker-tokens/claude-worker-token-store'
import { WORKER_ACCOUNT_SPREAD } from '../../../../shared/orchestration/worker-accounts/worker-account-grant'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { OrchestrationDb } from '../db/orchestration-db'
import { getRemoteRunLink } from '../db/remote-owned/remote-run-links'
import {
  getRemoteDispatch,
  isRemoteDispatchTerminal
} from '../db/remote-owned/remote-dispatch-records'
import {
  bindGatewayLaunchBranch,
  getCredentialGateway
} from '../../../credential-gateway/credential-gateway-runtime'
import { deleteStoredGatewayLaunches } from '../../../credential-gateway/credential-gateway-launch-store'
import { callRemoteOwnedServer } from '../federation/remote-owned/remote-owned-calls'
import { noteAccountExhausted, workerAccountCandidates } from './worker-account-candidates'
import { grantIdFor } from './worker-account-grant-send'
import { startGatewayGrantIds } from './worker-review-grants'
import {
  allWorkerAccountHandoutGrantIds,
  currentWorkerAccountHandout,
  recordWorkerAccountHandout
} from './worker-account-handouts'
import { pickWorkerAccount } from './worker-account-pick'
import { hostTakesWorkerLogins } from './worker-account-trust'
import { isWorkerFleetOn } from '../federation/worker-fleet-switch'

type LimitReport = {
  dispatchId: string
  accountId: string
  resetsAt: number | null
  restGeneration: number
}
type SwitchItem = {
  conversationId: string
  messageId: string
  dispatchId?: string
  payload: string
}

const SWITCH_TIMEOUT_MS = 60_000
// A worker moved this recently is not moved again by a second report of the same limit.
const SWITCH_COOLDOWN_MS = 5 * 60_000
const RETRY_DELAYS_MS = [30_000, 120_000]
const RETRIED_STATES = new Set(['busy', 'stop_failed', 'failed'])
const inFlight = new Set<string>()

function parseJson(value: unknown): unknown {
  if (typeof value !== 'string') {
    return value
  }
  try {
    return JSON.parse(value)
  } catch {
    return null
  }
}

const SwitchAnswer = lazyZodSchema(() => z.object({ state: z.string() }))

const LimitMail = lazyZodSchema(() =>
  z.object({
    dispatchId: z.string().nullish(),
    message: z.object({ payload: z.string().nullish() })
  })
)

const LimitFacts = lazyZodSchema(() =>
  z.object({
    dispatchId: z.string().optional(),
    failureKind: z.literal('usageLimitReached'),
    resetsAt: z.string().optional(),
    restGeneration: z.number().int().nonnegative(),
    account: z.object({ agent: z.literal('claude'), accountId: z.string().min(1) })
  })
)

/** A usage-limit report on a Claude account; the Dispatch comes from the item, never its text. */
export function readClaudeLimitReport(item: SwitchItem): LimitReport | null {
  const mail = LimitMail.safeParse(parseJson(item.payload))
  const facts = mail.success ? LimitFacts.safeParse(parseJson(mail.data.message.payload)) : null
  const dispatchId = item.dispatchId ?? (mail.success ? mail.data.dispatchId : undefined)
  if (!facts?.success || !dispatchId) {
    return null
  }
  const resetsAt = Date.parse(facts.data.resetsAt ?? '')
  return {
    dispatchId,
    accountId: facts.data.account.accountId,
    restGeneration: facts.data.restGeneration,
    resetsAt: Number.isNaN(resetsAt) ? null : resetsAt
  }
}

/** The best other account with usage left that has a worker login; null when there is none. */
async function nextAccount(
  runtime: OrcaRuntimeService,
  limitedAccountId: string
): Promise<{ accountId: string; token: string } | null> {
  const candidates = workerAccountCandidates(
    await runtime.getAccountsSnapshot(),
    'claude',
    () => false
  )
  const tokens = new Map<string, string>()
  for (const candidate of candidates) {
    const token =
      candidate.accountId === limitedAccountId
        ? null
        : await readClaudeWorkerToken(candidate.accountId)
    if (token) {
      tokens.set(candidate.accountId, token)
    }
  }
  // Only accounts the owner allowed for workers (a saved worker login) take part in the ranking.
  const pick = pickWorkerAccount(
    WORKER_ACCOUNT_SPREAD,
    candidates.filter((candidate) => tokens.has(candidate.accountId))
  )
  // A pick that waits on a reset is no better than staying: the reset continues the worker.
  if (pick.kind !== 'account' || pick.exhaustedUntil !== undefined) {
    return null
  }
  return { accountId: pick.accountId, token: tokens.get(pick.accountId)! }
}

/**
 * The coordinator's answer to a worker it gave a login that hit its usage limit: the worker moves to
 * another account with usage left, by this computer's own readings, resumes its conversation and
 * redoes the cut turn once. Believed only where this Orca's own handout record matches the report;
 * with no account left the worker stays and goes on at the reset.
 */
export async function switchAccountAfterUsageLimit(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  item: SwitchItem,
  attempt = 0
): Promise<string> {
  const report = readClaudeLimitReport(item)
  const link = report ? getRemoteRunLink(db, item.conversationId) : undefined
  if (!report || !link || link.state !== 'open') {
    return 'not_a_limit'
  }
  if (!hostTakesWorkerLogins(link.environment_id, link.peer_fingerprint)) {
    return 'host_not_trusted'
  }
  const handout = currentWorkerAccountHandout(
    db,
    item.conversationId,
    report.dispatchId,
    grantIdFor
  )
  if (!handout || handout.account_id !== report.accountId) {
    return 'not_ours'
  }
  noteAccountExhausted(report.accountId, report.resetsAt)
  if (handout.dispatch_id && Date.now() - handout.created_at < SWITCH_COOLDOWN_MS) {
    return 'cooldown'
  }
  if (inFlight.has(report.dispatchId)) {
    return 'busy'
  }
  const next = await nextAccount(runtime, report.accountId)
  if (!next) {
    return 'none_left'
  }
  inFlight.add(report.dispatchId)
  let state: string
  try {
    const key = `${item.conversationId}\n${item.messageId}`
    const grantId = `grant-${createHash('sha256').update(`switch\n${key}`).digest('hex').slice(0, 32)}`
    const answer = await callRemoteOwnedServer(runtime, link, {
      method: 'orchestration.workerAccountSwitch',
      params: {
        dispatchId: report.dispatchId,
        expectedGrantId: handout.grant_id,
        expectedRestGeneration: report.restGeneration,
        grant: {
          grantId,
          agent: 'claude',
          accountId: next.accountId,
          credential: { kind: 'claude-setup-token', token: next.token }
        }
      },
      timeoutMs: SWITCH_TIMEOUT_MS,
      whileLink: ['open']
    }).catch(() => ({ state: 'failed' }))
    const parsed = SwitchAnswer.safeParse(answer)
    state = parsed.success ? parsed.data.state : 'failed'
    if (state === 'switched') {
      recordWorkerAccountHandout(db, {
        grant_id: grantId,
        conversation_id: item.conversationId,
        account_id: next.accountId,
        dispatch_id: report.dispatchId
      })
    }
  } finally {
    inFlight.delete(report.dispatchId)
  }
  const delay = RETRY_DELAYS_MS[attempt]
  if (RETRIED_STATES.has(state) && delay !== undefined) {
    setTimeout(() => {
      void switchAccountAfterUsageLimit(runtime, db, item, attempt + 1).catch(() => undefined)
    }, delay).unref()
  }
  return state
}

const SettledState = lazyZodSchema(() => z.object({ dispatchId: z.string().min(1) }))

/**
 * After an item from a paired host is imported: a worker of this coordinator that settled there
 * loses its gateway tokens at once, so nothing on that host can use this coordinator's accounts for it.
 */
export function revokeGatewayTokensOfSettledWorker(
  db: OrchestrationDb,
  item: { conversationId: string; payload: string }
): number {
  const gateway = getCredentialGateway()
  const parsed = SettledState.safeParse(parseJson(item.payload))
  if (!gateway || !parsed.success) {
    return 0
  }
  const dispatch = getRemoteDispatch(db, parsed.data.dispatchId)
  if (!dispatch || dispatch.conversation_id !== item.conversationId) {
    return 0
  }
  return isRemoteDispatchTerminal(dispatch)
    ? revokeGatewayTokensOfDispatch(db, item.conversationId, dispatch.dispatch_id)
    : 0
}

/**
 * Ends every gateway token this coordinator ever gave one remote worker (its start's grant and each
 * switch's): when it settles there, when this coordinator stops or abandons it, or when a move
 * supersedes it. Its agent then gets no more answers on this coordinator's accounts.
 */
export function revokeGatewayTokensOfDispatch(
  db: OrchestrationDb,
  conversationId: string,
  dispatchId: string
): number {
  const grantIds = allWorkerAccountHandoutGrantIds(
    db,
    conversationId,
    dispatchId,
    startGatewayGrantIds
  )
  const gateway = getCredentialGateway()
  // With the credential gateway off its stored launches are revoked directly, so they never come back on start.
  return gateway
    ? grantIds.reduce((revoked, grantId) => revoked + gateway.tokens.revokeGrant(grantId), 0)
    : deleteStoredGatewayLaunches(db, { grantIds })
}

/** What an imported item from a paired host means for the accounts this coordinator handed out. */
export function afterWorkerItemImported(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  item: SwitchItem
): void {
  if (!isWorkerFleetOn(runtime)) {
    return
  }
  revokeGatewayTokensOfSettledWorker(db, item)
  // A worker on an account this Orca gave it that hit its limit moves to one with usage.
  void switchAccountAfterUsageLimit(runtime, db, item).catch(() => {
    // Its RPC carries a login, so nothing of it is logged.
    console.warn('[orchestration] moving a worker to another account failed')
  })
}

/** Binds a remote worker's gateway launches to its branch, once its host reports it (the start's
 *  worktree, or the branch a move restored onto): its git pushes may update only that branch. */
export function bindGatewayLaunchBranchForDispatch(
  db: OrchestrationDb,
  conversationId: string,
  dispatchId: string,
  branch: string
): number {
  const dispatch = getRemoteDispatch(db, dispatchId)
  if (dispatch?.conversation_id !== conversationId) {
    return 0
  }
  return bindGatewayLaunchBranch(
    allWorkerAccountHandoutGrantIds(db, conversationId, dispatchId, (key) => [grantIdFor(key)]),
    branch,
    { dispatchId, taskId: dispatch.task_id }
  )
}
