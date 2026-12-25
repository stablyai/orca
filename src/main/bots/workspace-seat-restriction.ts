import type { BotGroupRuntime } from './bot-group-runtime'
import { childSessions, confirmEndedInstance, risk } from './workspace-stop-inventory'
import { requireStructuredHost } from './hosts/bot-structured-host'
import { neverOpenedWorkspace, stopWorkspaceSession, idle } from './bot-workspace-stop'
import { remainingWaitingQueuedCards, returnStoppedQueuedCards } from './bot-group-stop'
import {
  readVerifiedExitProof,
  readWorkspaceProcessHandle,
  recordWorkspaceExitProof
} from '../runtime/orchestration/db/bot-groups/bot-group-workspace-stops'
import { verifyPersistedProcessHandleDead } from './workspace-stop-proof'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'

export { inspectWorkspaceStopStatus, type WorkspaceStopStatusReport } from './workspace-stop-status'
export {
  reconcileWorkspaceReceipt,
  redeliverWorkspaceReceipt,
  type WorkspaceReceiptVerifyResult
} from './workspace-receipt-reconcile'

type Host = Awaited<ReturnType<typeof requireStructuredHost>>

function unlockTicket(groups: BotGroupRuntime, groupId: string, ticket: string): boolean {
  const { db } = groups.db
  const t1 = db
    .prepare(
      'UPDATE bot_workspace_restriction_tickets SET pending=0 WHERE group_id=? AND ticket=? AND pending=1'
    )
    .run(groupId, ticket)
  const t2 = db
    .prepare(
      'UPDATE bot_workspace_restrictions SET pending=0 WHERE group_id=? AND ticket=? AND pending=1'
    )
    .run(groupId, ticket)
  return Number(t1.changes) > 0 || Number(t2.changes) > 0
}

function readEndedChildProof(
  host: Host,
  id: string,
  expectedFence: number | undefined,
  priorGeneration: string | null | undefined
) {
  const ended = host.reads.workspaceEndedChild?.(id)
  if (
    !ended ||
    ended.rootGone !== true ||
    ended.workloadExited !== true ||
    ended.deathEvidenceKind ||
    ended.outcomeLost ||
    typeof ended.generation !== 'string' ||
    !Number.isSafeInteger(ended.fence)
  ) {
    return null
  }
  if (expectedFence !== undefined && ended.fence !== expectedFence) {
    return null
  }
  if (priorGeneration && ended.generation !== priorGeneration) {
    return null
  }
  return { fence: ended.fence, generation: ended.generation }
}

async function resolveIdleInstanceProof(
  groups: BotGroupRuntime,
  host: Host,
  id: string,
  prior: { fence: number; generation: string | null } | undefined
) {
  const conn = groups.db
  const expectedFence = prior?.fence ?? host.deps.store.getRecord(id)?.lease?.runtimeFence
  const stored = readVerifiedExitProof(conn, id, expectedFence, prior?.generation)
  if (stored) {
    return stored
  }
  const ended = readEndedChildProof(host, id, expectedFence, prior?.generation)
  if (ended) {
    recordWorkspaceExitProof(conn, {
      sessionId: id,
      fence: ended.fence,
      generation: ended.generation,
      rootExited: true,
      workloadExited: true
    })
    return ended
  }
  const handle = readWorkspaceProcessHandle(conn, id, expectedFence, prior?.generation)
  if (!handle) {
    return null
  }
  const recordLoc = host.deps.store.getRecord(id)?.location
  const dead = await verifyPersistedProcessHandleDead({
    ...handle,
    ...(recordLoc ? { hostId: recordLoc.executionHostId, wslDistro: recordLoc.wslDistro } : {})
  })
  if (!dead) {
    return null
  }
  recordWorkspaceExitProof(conn, {
    sessionId: id,
    fence: handle.fence,
    generation: handle.generation,
    rootExited: true,
    workloadExited: true
  })
  return { fence: handle.fence, generation: handle.generation }
}

async function recheckSingleTicket(
  groups: BotGroupRuntime,
  host: Host,
  groupId: string,
  ticket: string
): Promise<void> {
  const conn = groups.db
  const { db } = conn
  const readParents = () =>
    db
      .prepare(
        'SELECT session_id FROM bot_workspace_revocations WHERE ticket=? ORDER BY session_id'
      )
      .all(ticket)
      .map((r) => String(r.session_id))
  const parents = readParents()
  const all = [...parents, ...childSessions(conn, parents)]
  const confirmedSet = new Set(
    db
      .prepare('SELECT session FROM bot_workspace_stop_instances WHERE ticket=? AND confirmed=1')
      .all(ticket)
      .map((r) => String(r.session))
  )
  const unconfirmedBySession = new Map<string, { fence: number; generation: string | null }>()
  for (const row of db
    .prepare(
      'SELECT session, fence, generation FROM bot_workspace_stop_instances WHERE ticket=? AND confirmed=0'
    )
    .all(ticket)) {
    unconfirmedBySession.set(String(row.session), {
      fence: Number(row.fence),
      generation: row.generation ? String(row.generation) : null
    })
  }
  const targets = new Set<string>(unconfirmedBySession.keys())
  for (const id of all) {
    if (!confirmedSet.has(id) && !neverOpenedWorkspace(host, conn, id)) {
      targets.add(id)
    }
  }
  for (const id of targets) {
    const active =
      Boolean(host.reads.workspaceStopChild?.(id)) ||
      host.reads.hasLiveChild(id) ||
      host.reads.agentStarting(id) ||
      host.hasChildWorkOpen(id)
    if (active) {
      await stopWorkspaceSession(host, id, `bot-group-stop:${groupId}`, { conn, ticket }).catch(
        () => undefined
      )
    } else if (idle(host, id)) {
      const proof = await resolveIdleInstanceProof(groups, host, id, unconfirmedBySession.get(id))
      if (proof) {
        confirmEndedInstance(conn, ticket, id, proof.fence, proof.generation)
      }
    }
  }
  const recordedParents = parents.filter((id) => host.deps.store.getRecord(id))
  await returnStoppedQueuedCards(groups, host, recordedParents, groupId)
  const waitingCards = await remainingWaitingQueuedCards(host, recordedParents)
  const inventory = [...readParents(), ...childSessions(conn, parents)]
  const confirmedAfter = new Set(
    db
      .prepare('SELECT session FROM bot_workspace_stop_instances WHERE ticket=? AND confirmed=1')
      .all(ticket)
      .map((r) => String(r.session))
  )
  const unconfirmedLeft = Boolean(
    db
      .prepare('SELECT 1 FROM bot_workspace_stop_instances WHERE ticket=? AND confirmed=0')
      .get(ticket)
  )
  const readyToUnlock =
    parents.length > 0 &&
    all.every((id) => idle(host, id)) &&
    waitingCards.length === 0 &&
    inventory.length === all.length &&
    inventory.every((id) => all.includes(id)) &&
    all.every((id) => confirmedAfter.has(id) || neverOpenedWorkspace(host, conn, id)) &&
    !unconfirmedLeft
  if (!readyToUnlock || !unlockTicket(groups, groupId, ticket)) {
    throw risk(conn, ticket)
  }
}

/** The policy transaction has already fenced each old execution, including negative
 * resume revisions. Never release from an acknowledgement or idle observation. */
export async function finishSeatRestriction(
  groups: BotGroupRuntime,
  groupId: string,
  ticket: string
) {
  const conn = groups.db
  const { db } = conn
  const ids = () =>
    db
      .prepare(
        'SELECT session_id FROM bot_workspace_revocations WHERE ticket=? ORDER BY session_id'
      )
      .all(ticket)
      .map((r) => String(r.session_id))
  const parents = ids()
  const all = [...parents, ...childSessions(conn, parents)]
  const host = await requireStructuredHost(groups.runtime)
  const running = all.filter((id) => !neverOpenedWorkspace(host, conn, id))
  const stopped = await Promise.allSettled(
    running.map((id) =>
      stopWorkspaceSession(host, id, `bot-group-stop:${groupId}`, { conn, ticket })
    )
  )
  const recordedParents = parents.filter((id) => host.deps.store.getRecord(id))
  await returnStoppedQueuedCards(groups, host, recordedParents, groupId)
  const waitingCards = await remainingWaitingQueuedCards(host, recordedParents)
  const inventory = [...ids(), ...childSessions(conn, parents)]
  if (
    !parents.length ||
    !all.every((id) => idle(host, id)) ||
    waitingCards.length > 0 ||
    inventory.length !== all.length ||
    inventory.some((id) => !all.includes(id)) ||
    stopped.some((s) => s.status !== 'fulfilled' || !s.value?.ok) ||
    all.some((id) => !running.includes(id) && !neverOpenedWorkspace(host, conn, id)) ||
    db
      .prepare('SELECT 1 FROM bot_workspace_stop_instances WHERE ticket=? AND confirmed=0')
      .get(ticket)
  ) {
    throw risk(conn, ticket)
  }
  if (!unlockTicket(groups, groupId, ticket)) {
    throw risk(conn, ticket)
  }
}

/** Controlled per-instance re-verification under the original restriction ticket.
 * Supports true cold restart via durable SQLite exit proofs (never depends on in-memory lastEndedChild),
 * strictly requires workloadExited === true, tracks late-spawned depth-3+ descendants, and unlocks
 * pending=0 only when every instance has confirmed exit proof, idle host state, and zero waiting cards. */
export async function recheckSeatRestriction(
  groups: BotGroupRuntime,
  groupId: string,
  requestedTicket?: string
): Promise<{ unlocked: boolean; tickets: string[] }> {
  return runKeyedSerializedOperation(groups.queues, groupId, async () => {
    const { db } = groups.db
    const pendingRows = requestedTicket
      ? db
          .prepare(
            `SELECT bot_id, ticket FROM bot_workspace_restriction_tickets WHERE group_id=? AND ticket=? AND pending=1
             UNION
             SELECT bot_id, ticket FROM bot_workspace_restrictions WHERE group_id=? AND ticket=? AND pending=1`
          )
          .all(groupId, requestedTicket, groupId, requestedTicket)
      : db
          .prepare(
            `SELECT bot_id, ticket FROM bot_workspace_restriction_tickets WHERE group_id=? AND pending=1
             UNION
             SELECT bot_id, ticket FROM bot_workspace_restrictions WHERE group_id=? AND pending=1
             ORDER BY bot_id, ticket`
          )
          .all(groupId, groupId)
    if (!pendingRows.length) {
      return { unlocked: true, tickets: [] }
    }
    const host = await requireStructuredHost(groups.runtime)
    const unlockedTickets: string[] = []
    for (const row of pendingRows) {
      const ticket = String(row.ticket)
      await recheckSingleTicket(groups, host, groupId, ticket)
      unlockedTickets.push(ticket)
    }
    groups.changed(groupId)
    return { unlocked: true, tickets: unlockedTickets }
  })
}

/** Startup recovery hook: attempt safe re-verification of any pending restriction tickets on disk. */
export async function recheckPendingRestrictionsOnStartup(groups: BotGroupRuntime): Promise<void> {
  const rows = groups.db.db
    .prepare(
      `SELECT DISTINCT group_id FROM bot_workspace_restriction_tickets WHERE pending=1
       UNION
       SELECT DISTINCT group_id FROM bot_workspace_restrictions WHERE pending=1`
    )
    .all()
  for (const row of rows) {
    const groupId = String(row.group_id)
    await recheckSeatRestriction(groups, groupId).catch(() => undefined)
  }
}
