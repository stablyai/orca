// Brings this Orca's delegations up to date with Sandbox Control: replays a PUT that never got an
// answer, sends owed cancels, settles each finished attempt once and acks it (consume) until the ack
// lands. Runs on start, on every delegation, and while any delegation is open; an Orca that was
// offline settles everything that finished meanwhile on its first pass.
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { MessageType } from '../../runtime/orchestration/db/orchestration-records'
import { WIRE_VERSION } from '../../../shared/cloud-bots/cloud-bots-wire-primitives'
import type { DelegationAttempt } from '../../../shared/cloud-bots/bot-delegation-wire'
import { CloudDelegationError, type CloudDelegationClient } from './cloud-delegation-client'
import {
  deferCloudDelegation,
  listOpenCloudDelegations,
  markCloudDelegationCancelSent,
  markCloudDelegationConsumed,
  recordCloudDelegationAttempt,
  type CloudDelegationRow
} from './cloud-delegation-records'
import { settleCloudDelegation } from './cloud-delegation-settle'
import { delegationRequestId } from './cloud-delegation-ids'
import { isTerminalAttemptState } from './cloud-delegation-phase'

const SETTLED_ACK_CODES = new Set(['not_found', 'consume_generation_mismatch', 'consumer_mismatch'])

export type CloudDelegationSyncDeps = {
  db: OrchestrationDb
  client: CloudDelegationClient
  consumer: string
  /** The team (or 'user') this Orca acts for now; rows made under another wait until it is back. */
  account: string
  now: () => number
  notify: (to: string, type: MessageType) => void
}

export type CloudDelegationSyncSummary = {
  /** Rows still owing a call after this pass. */
  open: number
  settled: number
  ownedElsewhere: number
}

export async function syncCloudDelegations(
  deps: CloudDelegationSyncDeps
): Promise<CloudDelegationSyncSummary> {
  const due = (rows: CloudDelegationRow[]) =>
    rows.filter((row) => row.account === deps.account && (row.retry_at ?? 0) <= deps.now())
  let settled = 0
  let ownedElsewhere = 0
  // Cancels first: a cancel is sticky there, so a PUT replayed after it allocates nothing.
  for (const row of due(listOpenCloudDelegations(deps.db))) {
    if (row.cancel_owed === 1 && row.state !== 'settled') {
      await sendCancel(deps, row)
    }
  }
  for (const row of due(listOpenCloudDelegations(deps.db))) {
    if (row.state === 'reserving') {
      await replayPut(deps, row)
    }
  }
  const accepted = due(listOpenCloudDelegations(deps.db)).filter((row) => row.state === 'accepted')
  if (accepted.length > 0) {
    const listed = await deps.client.listUnconsumed(deps.consumer).catch(() => null)
    ownedElsewhere = listed?.ownedElsewhere ?? 0
    const byId = new Map(listed?.attempts.map((attempt) => [attempt.attemptId, attempt]) ?? [])
    for (const row of accepted) {
      const attempt = byId.get(row.attempt_id) ?? (await readOne(deps, row))
      if (attempt && observe(deps, row, attempt)) {
        settled += 1
      }
    }
  }
  for (const row of due(listOpenCloudDelegations(deps.db))) {
    if (row.state === 'settled' && row.consume_owed === 1) {
      await sendConsume(deps, row)
    }
  }
  return { open: listOpenCloudDelegations(deps.db).length, settled, ownedElsewhere }
}

/** Step 3 of 4.4.7: a crash after D1 accepted the PUT is handled by sending the same PUT again. */
async function replayPut(deps: CloudDelegationSyncDeps, row: CloudDelegationRow): Promise<void> {
  try {
    const attempt = await deps.client.put(row.attempt_id, JSON.parse(row.request))
    observe(deps, row, attempt)
  } catch (error) {
    if (error instanceof CloudDelegationError && error.definitive) {
      // Refused after the start already answered: the Task fails with the reason, as a worker would.
      settleWith(deps, row, refusedAttempt(row, error))
      return
    }
    deferCloudDelegation(deps.db, row.dispatch_id, errorText(error), deps.now())
  }
}

async function readOne(
  deps: CloudDelegationSyncDeps,
  row: CloudDelegationRow
): Promise<DelegationAttempt | null> {
  try {
    return await deps.client.get(row.attempt_id)
  } catch (error) {
    // Orca Cloud removes a record 90 days after it ends. A 404 sooner is something else (another
    // person signed in on this account, say): never a reason to give the Task up, so it waits.
    if (
      error instanceof CloudDelegationError &&
      error.code === 'not_found' &&
      deps.now() - sqliteUtcMs(row.created_at) >= DELEGATION_RECORD_TTL_MS
    ) {
      return expiredAttempt(row, deps.now())
    }
    deferCloudDelegation(deps.db, row.dispatch_id, errorText(error), deps.now())
    return null
  }
}

/** How long Orca Cloud keeps a finished delegation's record (sandbox-control delegation-retention.ts). */
export const DELEGATION_RECORD_TTL_MS = 90 * 24 * 60 * 60_000

/** `datetime('now')` text (UTC, no zone) as epoch ms. */
function sqliteUtcMs(text: string): number {
  return Date.parse(`${text.replace(' ', 'T')}Z`)
}

function expiredAttempt(row: CloudDelegationRow, now: number): DelegationAttempt {
  return {
    attemptId: row.attempt_id,
    state: 'lost',
    consumer: row.consumer,
    consumerGeneration: row.consumer_generation,
    consumedGeneration: null,
    failure: {
      code: 'expired',
      message: 'Orca Cloud no longer has this result: it keeps one for 90 days.'
    },
    createdAt: now,
    updatedAt: now
  }
}

/** Records the attempt and settles it once it is terminal. True when this pass settled it. */
function observe(
  deps: CloudDelegationSyncDeps,
  row: CloudDelegationRow,
  attempt: DelegationAttempt
): boolean {
  recordCloudDelegationAttempt(deps.db, row.dispatch_id, attempt)
  if (!isTerminalAttemptState(attempt.state)) {
    return false
  }
  return settleWith(deps, row, attempt)
}

function settleWith(
  deps: CloudDelegationSyncDeps,
  row: CloudDelegationRow,
  attempt: DelegationAttempt
): boolean {
  const settlement = settleCloudDelegation(deps.db, row.dispatch_id, attempt)
  if (settlement.kind === 'settled' && settlement.mail) {
    deps.notify(settlement.mail.to, settlement.mail.type)
  }
  return settlement.kind === 'settled'
}

async function sendCancel(deps: CloudDelegationSyncDeps, row: CloudDelegationRow): Promise<void> {
  try {
    const attempt = await deps.client.cancel(row.attempt_id, {
      v: WIRE_VERSION,
      requestId: delegationRequestId(row.attempt_id, 'cancel'),
      consumer: row.consumer,
      reason: row.cancel_reason ?? 'stopped'
    })
    markCloudDelegationCancelSent(deps.db, row.dispatch_id)
    observe(deps, row, attempt)
  } catch (error) {
    if (error instanceof CloudDelegationError && error.definitive) {
      // Orca Cloud decided (no such attempt there, or not this caller's): resending gets the same answer.
      markCloudDelegationCancelSent(deps.db, row.dispatch_id)
      deferCloudDelegation(deps.db, row.dispatch_id, errorText(error), deps.now())
      return
    }
    deferCloudDelegation(deps.db, row.dispatch_id, errorText(error), deps.now())
  }
}

/** After the local commit: retried until acknowledged. A replay with the same generation acks again. */
async function sendConsume(deps: CloudDelegationSyncDeps, row: CloudDelegationRow): Promise<void> {
  try {
    await deps.client.consume(row.attempt_id, {
      v: WIRE_VERSION,
      requestId: delegationRequestId(row.attempt_id, 'consume', row.consumer_generation),
      consumer: row.consumer,
      generation: row.consumer_generation
    })
    markCloudDelegationConsumed(deps.db, row.dispatch_id)
  } catch (error) {
    // No attempt there (a refused PUT), or one already acked: nothing is left to ack. Anything else retries.
    if (error instanceof CloudDelegationError && SETTLED_ACK_CODES.has(error.code)) {
      markCloudDelegationConsumed(deps.db, row.dispatch_id)
      return
    }
    deferCloudDelegation(deps.db, row.dispatch_id, errorText(error), deps.now())
  }
}

function refusedAttempt(row: CloudDelegationRow, error: CloudDelegationError): DelegationAttempt {
  const now = Date.now()
  return {
    attemptId: row.attempt_id,
    state: 'failed',
    consumer: row.consumer,
    consumerGeneration: row.consumer_generation,
    consumedGeneration: null,
    failure: { code: error.code, message: error.message },
    createdAt: now,
    updatedAt: now
  }
}

function errorText(error: unknown): string {
  return error instanceof CloudDelegationError
    ? `${error.code}: ${error.message}`
    : error instanceof Error
      ? error.message
      : String(error)
}
