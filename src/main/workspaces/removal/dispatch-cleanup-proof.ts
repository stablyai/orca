import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { makePaneKey, isTerminalLeafId } from '#shared/workspace-layout/stable-pane-id'
import type { RuntimeTerminalSummary } from '#shared/terminal/runtime/runtime-terminal-contracts'
import { dispatchCompletionEpoch } from '../../runtime/orchestration/db/dispatch-context/dispatch-completion-epoch'
import { z } from 'zod'
import { readWorkerTerminalHostScope } from '#shared/orchestration/workers/worker-terminal-host-scope'
import type { OrchestrationDbConnection } from '../../runtime/orchestration/db/orchestration-db'
import { parseWorkerTerminalPriorOwnerIds } from '../../runtime/orchestration/db/pane-key-match'
import {
  WORKER_SETTLED_STATE_SET,
  SETTLED_DISPATCH_CONTEXT_STATUSES
} from '../../runtime/orchestration/terminal-authority/release/worker-terminal-ownership'
import { sessionIdFromStructuredWorkerIncarnation } from '../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-incarnation'
import {
  queryBotOrchestrationRows,
  type BotOrchestrationRawRows
} from '../cleanup/scan/workspace-cleanup-bot-orchestration-queries'
import type { CleanupTarget } from './cleanup-gate'

const effects = lazyZodSchema(() =>
  z.array(
    z.object({
      kind: z.string(),
      action: z.string().optional(),
      id: z.string().optional(),
      worktreeInstanceId: z.string().optional(),
      hostScope: z.string().optional(),
      sessionId: z.string().optional()
    })
  )
)

function local(scope: string | undefined | null) {
  const parsed = readWorkerTerminalHostScope(scope)
  return parsed.kind === 'local' && parsed.scope !== null
}

type DispatchProof =
  | 'ownership_unverifiable'
  | 'attached_conversation'
  | 'dispatch_not_released'
  | 'dispatch_reassigned'
  | { sessions: ReadonlySet<string> }

export function dispatchCleanupProof(
  db: OrchestrationDbConnection,
  target: CleanupTarget,
  dispatch: string,
  attached: readonly RuntimeTerminalSummary[] = [],
  updates: ReadonlyMap<string, number> = new Map()
): DispatchProof {
  db.db.exec('SAVEPOINT guarded_cleanup_read')
  try {
    const rows = queryBotOrchestrationRows(db, [target.id])
    if (!rows || target.host !== 'local' || !target.instance) {
      return 'ownership_unverifiable'
    }
    const proof = matchDispatch(rows, target, dispatch)
    if (typeof proof === 'string') {
      return proof
    }
    const links = z
      .array(
        z.object({
          terminal_handle: z.string(),
          pane_key: z.string().nullable(),
          process_incarnation: z.string().nullable(),
          release_completed_at: z.string().nullable()
        })
      )
      .parse(
        db.db
          .prepare(
            'SELECT terminal_handle, pane_key, process_incarnation, release_completed_at FROM worker_terminal_resources WHERE worktree_id=? AND owner_dispatch_id=?'
          )
          .all(target.id, dispatch)
      )
    for (const terminal of attached) {
      if (terminal.executionHostId !== 'local' || !isTerminalLeafId(terminal.leafId)) {
        return 'ownership_unverifiable'
      }
      const link = links.find(
        (t) =>
          t.terminal_handle === terminal.handle &&
          t.pane_key === makePaneKey(terminal.tabId, terminal.leafId)
      )
      if (!link) {
        return 'attached_conversation'
      }
      if (!terminal.incarnationId || terminal.incarnationId !== link.process_incarnation) {
        return 'ownership_unverifiable'
      }
    }
    for (const [id, updated] of updates) {
      if (!proof.sessions.has(id)) {
        return 'attached_conversation'
      }
      const link = links.find(
        (t) => sessionIdFromStructuredWorkerIncarnation(t.process_incarnation) === id
      )
      const released = dispatchCompletionEpoch(
        link?.release_completed_at ?? rows.dispatchMetaById.get(dispatch)?.completed_at
      )
      if (released === null || !Number.isSafeInteger(updated)) {
        return 'ownership_unverifiable'
      }
      if (updated > released) {
        return 'attached_conversation'
      }
    }
    return proof
  } finally {
    db.db.exec('RELEASE guarded_cleanup_read')
  }
}

function matchDispatch(
  rows: BotOrchestrationRawRows,
  target: CleanupTarget,
  dispatch: string
): DispatchProof {
  const workers = [...rows.localDispatches, ...rows.remoteAttachments]
  const requested = workers.filter((w) => w.dispatch_id === dispatch)
  if (requested.length !== 1) {
    return 'ownership_unverifiable'
  }
  const worker = requested[0]!
  const resources = rows.worktreeTerminals
  const sessions = new Set<string>()
  const chain = new Set([dispatch])
  let origin: string | undefined
  for (const t of resources) {
    if (!local(t.host_scope) || t.worktree_id !== target.id) {
      return 'ownership_unverifiable'
    }
    if (t.owner_dispatch_id !== dispatch) {
      return 'dispatch_reassigned'
    }
    if (
      t.release_state !== 'released' ||
      t.ownership_state !== 'released' ||
      t.retained_reason ||
      !t.release_completed_at
    ) {
      return 'dispatch_not_released'
    }
    const prior = parseWorkerTerminalPriorOwnerIds(t.prior_owner_dispatch_ids)
    if (!prior || !t.origin_dispatch_id || (origin && origin !== t.origin_dispatch_id)) {
      return 'ownership_unverifiable'
    }
    origin = t.origin_dispatch_id
    if (
      (prior[0] ?? dispatch) !== origin ||
      prior.includes(dispatch) ||
      new Set(prior).size !== prior.length
    ) {
      return 'ownership_unverifiable'
    }
    for (const id of prior) {
      chain.add(id)
    }
    const session = sessionIdFromStructuredWorkerIncarnation(t.process_incarnation)
    if (session) {
      sessions.add(session)
    }
  }
  if (rows.dispatchTerminals.some((t) => !resources.some((r) => r.id === t.id))) {
    return 'ownership_unverifiable'
  }
  if (workers.some((w) => !chain.has(w.dispatch_id))) {
    return 'dispatch_reassigned'
  }
  if (!resources.length && (worker.stage !== 'released' || worker.terminal_handle)) {
    return 'dispatch_not_released'
  }
  return verifyOwnershipChain(rows, target, dispatch, chain, origin, sessions)
}

function verifyOwnershipChain(
  rows: BotOrchestrationRawRows,
  target: CleanupTarget,
  dispatch: string,
  chain: ReadonlySet<string>,
  origin: string | undefined,
  sessions: Set<string>
): DispatchProof {
  const workers = [...rows.localDispatches, ...rows.remoteAttachments]
  const resources = rows.worktreeTerminals
  for (const id of chain) {
    const meta = rows.dispatchMetaById.get(id)
    const matches = workers.filter((w) => w.dispatch_id === id)
    if (matches.length !== 1 || !meta || (meta.host_scope && !local(meta.host_scope))) {
      return 'ownership_unverifiable'
    }
    if (
      !WORKER_SETTLED_STATE_SET.has(matches[0]!.state) ||
      !SETTLED_DISPATCH_CONTEXT_STATUSES.has(meta.status) ||
      rows.pendingQuestionDispatches.has(id) ||
      rows.unreadReportDispatches.has(id) ||
      rows.unreadReportHandles.size
    ) {
      return 'dispatch_not_released'
    }
    const parsed = effects.safeParse(JSON.parse(matches[0]!.effects))
    if (!parsed.success) {
      return 'ownership_unverifiable'
    }
    const creations = parsed.data.filter(
      (e) => e.kind === 'worktree' && e.action?.startsWith('created_')
    )
    if (id === (origin ?? dispatch)) {
      const created = creations[0]
      if (
        creations.length !== 1 ||
        !created ||
        created.action !== 'created_child' ||
        created.id !== target.id ||
        created.worktreeInstanceId !== target.instance ||
        !local(created.hostScope)
      ) {
        return 'ownership_unverifiable'
      }
    } else if (creations.length) {
      return 'dispatch_reassigned'
    }
    if (id === dispatch) {
      for (const e of parsed.data) {
        if (e.kind !== 'terminal' || !e.sessionId) {
          continue
        }
        if (resources.length && !sessions.has(e.sessionId)) {
          return 'ownership_unverifiable'
        }
        sessions.add(e.sessionId)
      }
    }
  }
  return { sessions }
}
